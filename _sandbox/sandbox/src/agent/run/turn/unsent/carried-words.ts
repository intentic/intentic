import { ATTACHMENT_LIMIT, type MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { MENTION_LIMIT } from "@intentic/sandbox-contract/text/mentions";
import type { Services } from "../../../../composition.js";
import type { LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import type { QueuedItem, TurnQueue } from "../../../../conversations/actor/conversation-queue.js";
import { conversationProfile } from "../../../../conversations/registry/agents-store.js";
import { opt } from "../../../../opt.js";
import type { ConversationTurn, Steer } from "../../../../seams/turn-starter.js";
import { spokenBy } from "../../../../seams/turn-speaker.js";
import { steeredBy } from "../../../context/speaker-note.js";
import { keepReceipt } from "../message-receipts.js";
import { queuedMessageOf } from "../queued-message.js";

type Words = Omit<QueuedItem, "revision">;

// A turn in flight that may have words to give back: the person's messages it opened on (none, for a turn the sandbox
// started), beside what was said into it since, which the run itself holds (LiveRun.said).
interface Carrying {
    readonly run: LiveRun;
    readonly opened?: readonly Words[];
}

/**
 * Words said straight into a live turn, as the message the queue would keep should no model read them: on what the
 * conversation runs on.
 */
export const wordsSaid = (services: Pick<Services, "agents">, conversationId: string, steer: Steer & { readonly speaker?: TurnSpeaker | undefined }): Words => {
    const entry = services.agents.entry(conversationId);
    return queuedMessageOf({
        voice: steer.voice,
        ...opt("outside", steer.outside),
        turn: {
            ...(entry === undefined ? {} : conversationProfile(entry)),
            conversationId,
            prompt: steer.text,
            ...opt("messageId", steer.messageId),
            ...opt("attachments", steer.attachments === undefined ? undefined : [...steer.attachments]),
            ...opt("mentions", steer.mentions === undefined ? undefined : [...steer.mentions]),
            ...opt("editorContext", steer.editorContext),
            ...opt("errand", steer.errand),
            ...spokenBy(steer.speaker),
        },
    });
};

/**
 * The turn the sandbox keeps when the door turns it away, with what was said into it while it waited there: no model read
 * either, so one press, or room in memory, sends both. Files past what a turn may carry are named in its words instead.
 */
export const withSaid = async (
    services: Pick<Services, "agents" | "members" | "ownerEmail">,
    input: ConversationTurn,
    said: readonly Words[],
): Promise<ConversationTurn> => {
    if (said.length === 0) {
        return input;
    }
    const words = await Promise.all(
        said.map(async ({ speaker, turn }) => [await steeredBy(services, input.conversationId, speaker), turn.prompt].filter((part) => part !== undefined && part !== "").join("\n\n")),
    );
    const files = [...new Set([input, ...said.map((item) => item.turn)].flatMap((turn) => turn.attachments ?? []))];
    const mentions = [...new Set([input, ...said.map((item) => item.turn)].flatMap((turn) => turn.mentions ?? []))].filter((path) => !files.includes(path));
    const over = files.slice(ATTACHMENT_LIMIT);
    return {
        ...input,
        prompt: [input.prompt, ...words, ...(over.length === 0 ? [] : [`Also attached: ${over.join(", ")}`])].filter((text) => text !== "").join("\n\n"),
        ...(files.length > 0 ? { attachments: files.slice(0, ATTACHMENT_LIMIT) } : {}),
        ...(mentions.length > 0 ? { mentions: mentions.slice(0, MENTION_LIMIT) } : {}),
        ...opt("editorContext", input.editorContext ?? said.find((item) => item.turn.editorContext !== undefined)?.turn.editorContext),
        ...opt("outsideWake", input.outsideWake ?? said.find((item) => item.outside !== undefined)?.outside),
    };
};

// What an ended run gives back: everything, where it ran nothing. Where the door refused a turn that stays on the record
// (nobody watched it, or the sandbox keeps it), only what a person said into it and nobody took: the sandbox's words and
// an agent's go with the turn they were for.
const unread = (run: LiveRun, opened: readonly Words[] = []): readonly Words[] => {
    if (run.ranNothing) {
        return [...opened, ...(run.said ?? [])];
    }
    return run.handsBack === true ? (run.said ?? []).filter((item) => item.voice === "person") : [];
};

/** What a stop asks of the admission about a turn whose request may not have left yet (turn-doors.ts stopTurn). */
export interface Admitted {
    // The ids of the messages the run delivers, for a run started on a person's words; undefined for any other, which no
    // queue could take back.
    readonly carries: (conversationId: string, run: LiveRun) => readonly string[] | undefined;
    // Puts the words of a turn just called back at the head of the queue, and answers the queue.
    readonly returned: (conversationId: string) => Promise<TurnQueue>;
}

/**
 * Every turn in flight with words of somebody's: a refusal at the door, or a stop before anything of it was sent, hands
 * them back to the queue, what was said into it while it waited along with what it opened on.
 */
export class CarriedWords {
    private readonly carrying = new Map<string, readonly Carrying[]>();

    carry(conversationId: string, run: LiveRun, batch: readonly Words[]): void {
        this.add(conversationId, { run, opened: [...batch] });
    }

    /** Words just said into a live turn, whoever started it and whatever became of its request: kept until a model has answered. */
    saidInto(conversationId: string, run: LiveRun | undefined, item: Words): MessageReceipt {
        if (run?.said !== undefined) {
            run.said.push(item);
            if (this.by(conversationId, run) === undefined) {
                this.add(conversationId, { run });
            }
        }
        return { delivered: "steered", ...opt("run", run?.id) };
    }

    idsOf(conversationId: string, run: LiveRun): readonly string[] | undefined {
        const opened = this.by(conversationId, run)?.opened;
        return opened === undefined ? undefined : [...opened, ...(run.said ?? [])].map((item) => item.id);
    }

    /** The words no model read go back to the head of the queue, held, for everyone to see; answers the queue. */
    handBack(daemon: Pick<Services, "conversations" | "logger">, conversationId: string): TurnQueue {
        const all = this.carrying.get(conversationId) ?? [];
        const still = all.filter(({ run }) => !run.done);
        if (still.length === 0) {
            this.carrying.delete(conversationId);
        } else {
            this.carrying.set(conversationId, still);
        }
        for (const { run, opened } of all.filter((carried) => carried.run.done)) {
            const batch = unread(run, opened);
            if (batch.length === 0) {
                continue;
            }
            const calledBack = run.departure?.calledBack === true;
            daemon.conversations.send(conversationId, { kind: "queue-returned", items: batch, hold: calledBack ? "stopped" : "refused" });
            for (const item of batch) {
                keepReceipt(daemon.conversations, conversationId, item.id, { delivered: "queued" });
            }
            const why = calledBack ? "a turn called back before it was sent" : "a refusal at the door";
            daemon.logger.info({ conversationId, run: run.id, messages: batch.length }, `admission: ${why} handed the words back to the queue`);
        }
        return daemon.conversations.queued(conversationId);
    }

    private add(conversationId: string, carrying: Carrying): void {
        this.carrying.set(conversationId, [...(this.carrying.get(conversationId) ?? []), carrying]);
    }

    private by(conversationId: string, run: LiveRun): Carrying | undefined {
        return this.carrying.get(conversationId)?.find((carried) => carried.run === run);
    }
}
