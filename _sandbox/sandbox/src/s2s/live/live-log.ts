import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import type { LiveLog, LiveOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2sKindOutcome, S2sReceived } from "../messages/kinds.js";
import type { S2sOutbox } from "../messages/outbox.js";
import type { ThreadsStore } from "../messages/threads-store.js";
import type { Held } from "./live-calls.js";

// THE LINE A CALL LEAVES in the conversation with each contact it was with, written by each side for itself once the call is
// over there. A contact whose sandbox never rang is sent word of it (the `call` kind), which waits in the outbox like any
// message and is filed as missed when it arrives.

export interface Ended {
    readonly row: ContactRow;
    readonly call: string;
    readonly by: string;
    readonly direction: "in" | "out";
    readonly startedAt: number;
    readonly log: LiveLog;
    // Its sandbox was never rung through to, and would take word of the call.
    readonly unheard: boolean;
}

/** How a call that is over came out between this sandbox and one contact. */
export const endedOf = (call: Held, row: ContactRow, now: number): Ended => {
    const seats = [...call.seats.values()];
    // Whoever's sitting down made it answered: on the host the contact's people, on a guest this sandbox's own.
    const theirs = seats.filter((seat) => seat.contact === (call.host ? row.id : undefined));
    const sat = theirs.filter((seat) => seat.since !== undefined);
    const outcome = (): LiveOutcome => {
        if (sat.length > 0) {
            return "answered";
        }
        const declined = call.host ? theirs.some((seat) => seat.state === "declined") : call.declined;
        return declined ? "declined" : call.host && !call.rung.has(row.id) ? "unreachable" : "missed";
    };
    const from = Math.min(...sat.map((seat) => seat.since ?? now));
    const until = Math.max(...sat.map((seat) => seat.until ?? now));
    const people = seats.filter((seat) => seat.since !== undefined || seat.state === "in").length;
    const how = outcome();
    return {
        row,
        call: call.id,
        by: call.by,
        direction: call.host ? "out" : "in",
        startedAt: call.startedAt,
        log: {
            outcome: how,
            video: call.video,
            ...opt("seconds", how === "answered" ? Math.max(0, Math.round((until - from) / 1_000)) : undefined),
            ...opt("people", how === "answered" && people > 2 ? people : undefined),
            ...opt("by", call.host ? undefined : call.by),
        },
        unheard: how === "unreachable" && !theirs.some((seat) => seat.reason?.includes("before calls") === true),
    };
};

const minutes = (seconds: number): string => (seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);

/** The line in plain words, for the `messages` command and an editor from before calls. */
export const logText = ({ outcome, video, seconds }: LiveLog): string => {
    const kind = video ? "video call" : "voice call";
    switch (outcome) {
        case "answered":
            return `${video ? "Video" : "Voice"} call, ${minutes(seconds ?? 0)}`;
        case "declined":
            return `Declined ${kind}`;
        case "unreachable":
            return `${video ? "Video" : "Voice"} call, could not be reached`;
        default:
            return `Missed ${kind}`;
    }
};

export interface LiveLogDeps {
    readonly threads: ThreadsStore;
    readonly outbox: Pick<S2sOutbox, "enqueue">;
    readonly now: () => number;
    readonly logger: Pick<Logger, "warn">;
}

// Files one line in the contact's conversation: its newest thread, or a first one.
const fileLine = async (deps: LiveLogDeps, contact: string, id: string, line: Pick<Ended, "direction" | "startedAt" | "log">, receivedAt: number): Promise<void> => {
    const newest = (await deps.threads.list())
        .filter((thread) => thread.contact === contact)
        .toSorted((a, b) => (b.messages.at(-1)?.sentAt ?? b.createdAt) - (a.messages.at(-1)?.sentAt ?? a.createdAt))[0];
    const filed = await deps.threads.file(
        { contact, ...opt("thread", newest?.id) },
        {
            id,
            direction: line.direction,
            kind: "call",
            text: logText(line.log),
            attachments: [],
            call: line.log,
            sentAt: line.startedAt,
            ...opt("receivedAt", line.direction === "in" ? receivedAt : undefined),
            // Only a call nobody took is news to whoever opens the conversation next.
            read: line.direction === "out" || line.log.outcome !== "missed",
        },
        [],
    );
    if (filed.kind !== "filed") {
        deps.logger.warn({ contact, reason: filed.reason }, "live: a call's line could not be filed");
    }
};

export const createLiveLog = (deps: LiveLogDeps) => ({
    /** The line of a call over here, and word of it to a contact it never rang at. */
    ended: async (ended: Ended): Promise<void> => {
        const id = uuidv7(deps.now());
        // It came when it rang, however long they talked.
        await fileLine(deps, ended.row.id, id, ended, ended.startedAt);
        if (ended.unheard) {
            await deps.outbox.enqueue({ contact: ended.row, payload: { kind: "call", call: ended.call, by: ended.by, video: ended.log.video, at: ended.startedAt } });
        }
    },
    /** Word of a call that never rang here, filed as missed. */
    received: async (row: ContactRow, { header, payload, receivedAt }: S2sReceived<"call">): Promise<S2sKindOutcome> => {
        const log: LiveLog = { outcome: "missed", video: payload.video, by: payload.by };
        await fileLine(deps, row.id, header.id, { direction: "in", startedAt: Math.min(payload.at, receivedAt), log }, receivedAt);
        return { stored: true };
    },
});
