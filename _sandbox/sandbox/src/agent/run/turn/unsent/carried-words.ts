import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../../composition.js";
import type { LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import type { QueuedItem, TurnQueue } from "../../../../conversations/actor/conversation-queue.js";
import { opt } from "../../../../opt.js";
import { keepReceipt } from "../message-receipts.js";

type Words = Omit<QueuedItem, "revision">;

// A person's turn in flight, with the messages it delivers.
interface Carrying {
    readonly run: LiveRun;
    readonly batch: Words[];
}

/** What a stop asks of the admission about a turn whose request may not have left yet (turn-doors.ts stopTurn). */
export interface Admitted {
    // The ids of the messages the run delivers, for a run started on a person's words; undefined for any other, which no
    // queue could take back.
    readonly carries: (conversationId: string, run: LiveRun) => readonly string[] | undefined;
    // Puts the words of a turn just called back at the head of the queue, and answers the queue.
    readonly returned: (conversationId: string) => Promise<TurnQueue>;
}

/** Every person's turn in flight: a refusal at the door, or a stop before anything of it was sent, hands its words back to the queue. */
export class CarriedWords {
    private readonly carrying = new Map<string, readonly Carrying[]>();

    carry(conversationId: string, run: LiveRun, batch: readonly Words[]): void {
        this.carrying.set(conversationId, [...(this.carrying.get(conversationId) ?? []), { run, batch: [...batch] }]);
    }

    /** Words just said into a live turn: called back before its request has left, it hands these back with the ones it opened on. */
    saidInto(conversationId: string, run: LiveRun | undefined, item: Words): MessageReceipt {
        if (run?.departure?.here === true) {
            this.by(conversationId, run)?.batch.push(item);
        }
        return { delivered: "steered", ...opt("run", run?.id) };
    }

    idsOf(conversationId: string, run: LiveRun): readonly string[] | undefined {
        return this.by(conversationId, run)?.batch.map((item) => item.id);
    }

    /** The words of the runs that ran nothing go back to the head of the queue, held, for everyone to see; answers the queue. */
    handBack(daemon: Pick<Services, "conversations" | "logger">, conversationId: string): TurnQueue {
        const all = this.carrying.get(conversationId) ?? [];
        const still = all.filter(({ run }) => !run.done);
        if (still.length === 0) {
            this.carrying.delete(conversationId);
        } else {
            this.carrying.set(conversationId, still);
        }
        for (const { run, batch } of all.filter((carried) => carried.run.done && carried.run.ranNothing)) {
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

    private by(conversationId: string, run: LiveRun): Carrying | undefined {
        return this.carrying.get(conversationId)?.find((carried) => carried.run === run);
    }
}
