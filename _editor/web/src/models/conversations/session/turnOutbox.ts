import { createBackoff } from "@intentic/base/async";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { shallowRef } from "vue";
import type { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import type { SentMessage } from "../../../client/sandbox/streams/turnStream";
import { wayOf } from "../run/turnRequest";
import { uuid } from "../../../lib/uuid";
import type { OutboxEntry } from "./sendOutbox";

// One conversation's words that did not reach the sandbox (sendOutbox.ts says why they wait rather than come back): sent
// again in the order written under the ids they first went out with, until the sandbox answers. `entries` is the one copy of
// them: the chat's foot draws it (waiting/chatFoot.ts), and none of them is a row of the transcript, which holds only what
// the sandbox has. What an answer then means for the turn (followed, handed back, left to the daemon's row) is the turn client's.

// What the outbox needs from the turn client it sends through.
export interface OutboxHost {
    // One request to the daemon, tried again briefly under the same id until `signal` ends the tries; throws when no answer came at all.
    readonly post: (body: ProcedureInput<`agent.run`>, signal: AbortSignal) => Promise<MessageReceipt | SandboxHttpError>;
    // What the sandbox's answer means for these words, which no longer wait here.
    readonly answered: (entry: OutboxEntry, receipt: MessageReceipt | SandboxHttpError) => void;
    // Words handed back to the composer, under the id they went out with.
    readonly giveBack: (sent: SentMessage, messageId: string) => void;
}

// What waits for words the sandbox never answered for: the request as built, what the person wrote, and when they sent it.
export const unsentOf = (body: ProcedureInput<`agent.run`>, sent: SentMessage, sentAt: number): OutboxEntry => ({
    messageId: body.messageId ?? uuid(),
    text: sent.text,
    attachments: sent.attachments,
    body,
    sentAt,
});

export class TurnOutbox {
    // Oldest first. Saved and restored with the tab's sandbox by useChat-sessions, which also asks for a flush whenever
    // the sandbox is back.
    readonly entries = shallowRef<readonly OutboxEntry[]>([]);
    // The flush under way, which a second ask joins rather than racing it for the same words.
    private flushing: Promise<void> | undefined;
    // Ends the tries of the flush under way, when a newer one takes over from it (`afresh`).
    private tries = new AbortController();
    private timer: ReturnType<typeof setTimeout> | undefined;
    // How long the next unasked try waits: soon after a failure, then backing off, so a long outage costs a request every
    // half minute rather than a steady drip; a reconnect asks at once whatever the ladder says.
    private readonly ladder = createBackoff({ floorMs: 2_000, capMs: 30_000 });

    constructor(private readonly host: OutboxHost) {}

    /**
     * Words that wait to go out, or that were saved waiting before this page loaded: tried again soon, in the order they were
     * written, which is not the order they failed in when two were out at once.
     */
    keep(...entries: readonly OutboxEntry[]): void {
        const waiting = new Set(this.entries.value.map((entry) => entry.messageId));
        const more = entries.filter((entry) => !waiting.has(entry.messageId));
        if (more.length > 0) {
            this.entries.value = [...this.entries.value, ...more].toSorted((a, b) => a.sentAt - b.sentAt);
        }
        this.schedule();
    }

    /**
     * Sends whatever waits, oldest first, until one finds no answer (then the rest wait with it, tried again on the ladder
     * or when the sandbox is back) or nothing waits. A second ask while one runs joins it, unless it is made `afresh` (the
     * sandbox just answered, a person pressed Send now): a try still out on the dead route can hang for its whole deadline,
     * so that one is given up and the words go again at once, under the same id, which can never deliver them twice.
     */
    flush({ afresh = false }: { readonly afresh?: boolean } = {}): Promise<void> {
        if (this.flushing !== undefined && !afresh) {
            return this.flushing;
        }
        if (this.entries.value.length === 0) {
            return Promise.resolve();
        }
        clearTimeout(this.timer);
        this.tries.abort();
        this.tries = new AbortController();
        const { signal } = this.tries;
        const flushing = (async (): Promise<void> => {
            for (let next = this.entries.value[0]; next !== undefined; next = this.entries.value[0]) {
                // In order: one that finds no answer holds every later one behind it.
                if (!(await this.resend(next, signal))) {
                    // Taken over from: the words are the newer flush's, and so is the next try.
                    if (!signal.aborted) {
                        this.schedule();
                    }
                    return;
                }
            }
            this.ladder.reset();
        })();
        this.flushing = flushing;
        void flushing.finally(() => {
            if (this.flushing === flushing) {
                this.flushing = undefined;
            }
        });
        return flushing;
    }

    /** Stops sending words that wait, and puts them back in the composer; they went nowhere, as far as this window knows. */
    cancel(messageId: string): void {
        const entry = this.entries.value.find((waiting) => waiting.messageId === messageId);
        if (entry === undefined) {
            return;
        }
        this.entries.value = this.entries.value.filter((waiting) => waiting !== entry);
        // Under the id they waited with: sent again unchanged, a sandbox that took them after all answers the resend.
        this.host.giveBack({ text: entry.text, attachments: entry.attachments, way: wayOf(entry.body) }, messageId);
        if (this.entries.value.length === 0) {
            clearTimeout(this.timer);
        }
    }

    private schedule(): void {
        clearTimeout(this.timer);
        if (this.entries.value.length > 0) {
            this.timer = setTimeout(() => void this.flush(), this.ladder.next());
        }
    }

    // One waiting message sent again. False when the sandbox still did not answer, or a newer flush sends it instead;
    // otherwise it is out of the outbox, whatever the answer, which the turn client acts on.
    private async resend(entry: OutboxEntry, signal: AbortSignal): Promise<boolean> {
        let receipt: MessageReceipt | SandboxHttpError;
        try {
            receipt = await this.host.post(entry.body, signal);
        } catch {
            // no answer is this send's only failure, and the false is it: the words keep waiting.
            return false;
        }
        if (signal.aborted) {
            return false;
        }
        this.entries.value = this.entries.value.filter((waiting) => waiting.messageId !== entry.messageId);
        this.host.answered(entry, receipt);
        return true;
    }
}
