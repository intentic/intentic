import { open } from "node:fs/promises";
import { join } from "node:path";
import type { OpenCodeEvent } from "@opencode/client";
import { parseJsonOr } from "@intentic/base/json";
import { type Started, startHolder } from "../../../agent/run/held/holder-client.js";
import { LineCutter } from "../../../agent/run/held/said-lines.js";
import { HOLDER_FILES } from "../../../sessions/held-files.js";
import { sessionOf } from "../opencode-frames.js";
import type { Tapped } from "./held-server.js";

// WHAT A SESSION'S SERVER SAID, KEPT WHERE A DAEMON THAT WAS NOT THERE CAN READ IT. OpenCode publishes its events once and
// keeps none of their payloads: `session.log` of the released server (2.6.7) answers only how far it is, and a stored
// message has neither the words a subagent wrote as it went nor the order its parts came in. So each held turn records
// the server's event stream for itself, from before its session does anything: `curl` under a holder of its own
// (_sandbox/run-holder), whose log is the stream as it came. The turn reads its events from there from the first one on,
// this daemon's or the next's alike, and where it is in them is a byte offset, as a held agent's output is.

/** Everything a turn draws, counts or waits on; the server's other events (every keystroke of its registries) stay out. */
const TYPES = [
    "session.created",
    "session.text.delta",
    "session.text.ended",
    "session.reasoning.delta",
    "session.reasoning.ended",
    "session.step.ended",
    "session.usage.updated",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.tool.input.started",
    "session.tool.input.ended",
    "session.tool.called",
    "session.tool.progress",
    "session.tool.success",
    "session.tool.failed",
    "session.retry.scheduled",
    "session.compaction.ended",
    "session.inbox.enqueued",
    "session.inbox.delivered",
    "session.inbox.cancelled",
    "form.created",
    "form.replied",
    "form.cancelled",
    "shell.exited",
    "shell.deleted",
] as const satisfies readonly OpenCodeEvent["type"][];

const TAPED: ReadonlySet<string> = new Set(TYPES);
export const isTaped = (type: string): boolean => TAPED.has(type);

const CURL = "/usr/bin/curl";

const eventsUrl = (url: string): string => {
    const at = new URL("/api/event", url);
    for (const type of TYPES) {
        at.searchParams.append("types", type);
    }
    return at.toString();
};

/** Starts the recording: `-q` so no curlrc of anybody's has a say, the credential from a file so it is on no command line. */
export const startTape = (server: Tapped, { logs, socket, stamp }: { readonly logs: string; readonly socket: string; readonly stamp: Readonly<Record<string, string>> }): Promise<Started> =>
    startHolder(
        { class: "agentRuntime", spawnDepth: 0 },
        { logs, socket, command: CURL, args: ["-q", "--silent", "--show-error", "--no-buffer", "--fail", "--noproxy", "*", "--config", server.auth, eventsUrl(server.url)], env: { ...process.env, ...stamp } },
    );

/** One event as the tape has it. `end`: the byte of the stream just past it. */
export interface Taped {
    readonly event: OpenCodeEvent;
    readonly end: number;
}

const FIELD = Buffer.from("data: ");

// What an event of a session's family carries in its line, whatever its type: its session's id, or its parent's. A form or
// a shell names neither in a place every version has kept, so those are read whoever they are.
const SESSIONLESS = ['"type":"form.', '"type":"shell.', '"type":"server.connected"'].map((text) => Buffer.from(text));

/**
 * The events of one session and what it opened beneath it, cut out of the stream. The server has one stream for every
 * session on it, so a line that names none of the family is dropped before it is parsed.
 */
export class TapeReader {
    private readonly cutter = new LineCutter();
    private readonly family: Buffer[] = [];

    /** Bytes taken so far, an unfinished event's included. */
    get taken(): number {
        return this.cutter.taken;
    }

    /** The session whose events, and whose children's, are read from here on. */
    follow(session: string): void {
        this.family.push(Buffer.from(session));
    }

    *take(bytes: Buffer): Generator<Taped> {
        for (const { line, end } of this.cutter.take(bytes)) {
            if (!line.subarray(0, FIELD.length).equals(FIELD) || !this.concerns(line)) {
                continue;
            }
            const event = parseJsonOr(line.subarray(FIELD.length).toString("utf8"), undefined) as OpenCodeEvent | undefined;
            if (event === undefined) {
                continue;
            }
            if (event.type === "session.created") {
                this.follow(event.data.sessionID);
            }
            yield { event, end };
        }
    }

    private concerns(line: Buffer): boolean {
        return this.family.some((session) => line.includes(session)) || SESSIONLESS.some((kind) => line.includes(kind));
    }
}

/** The first `said` bytes of a tape, from its log: what was recorded before this daemon came. */
export const readTape = async (logs: string, said: number, take: (bytes: Buffer) => void): Promise<void> => {
    const file = await open(join(logs, HOLDER_FILES.output));
    try {
        const chunk = Buffer.alloc(1024 * 1024);
        for (let at = 0; at < said; ) {
            const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, said - at), at);
            if (bytesRead === 0) {
                throw new Error("its recording is shorter than its holder says");
            }
            // Copied: an unfinished line waits in the reader while the chunk is filled again.
            take(Buffer.from(chunk.subarray(0, bytesRead)));
            at += bytesRead;
        }
    } finally {
        await file.close();
    }
};

const EXECUTION_FAILED = "session.execution.failed";
// How OpenCode files a provider it could not reach (opencode-failures.ts).
const UNREACHABLE = "provider.transport";

/** What a tape says of a turn a daemon may go on with: the last of the session's own events, by where each ends. */
export class TapePast {
    // Where the latest of the session's own events ends.
    last = 0;
    private readonly said: { readonly inboxID: string; readonly end: number }[] = [];
    private failedAt: number | undefined;

    constructor(private readonly session: string) {}

    note({ event, end }: Taped): void {
        if (sessionOf(event) !== this.session) {
            return;
        }
        this.last = end;
        this.failedAt = event.type === EXECUTION_FAILED && event.data.error.type === UNREACHABLE ? end : undefined;
        if (event.type === "session.inbox.enqueued" && event.data.item.type === "user") {
            this.said.push({ inboxID: event.data.inboxID, end });
        }
    }

    /** What was said to the session past `from`, in order. */
    saidSince(from: number): readonly string[] {
        return this.said.flatMap(({ inboxID, end }) => (end > from ? [inboxID] : []));
    }

    /** The session gave up on its provider with nothing after, past `drawn`: likelier the daemon's own door it could not reach. */
    gaveUpUnheard(drawn: number): boolean {
        return this.failedAt !== undefined && this.failedAt > drawn;
    }
}
