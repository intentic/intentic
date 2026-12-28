import { within } from "@intentic/base/async";
import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { speakerVoice } from "@intentic/sandbox-contract/schemas/speaker";
import { computed, type Ref, shallowRef, watch } from "vue";
import { queueFromMessages } from "../../drafts/bookings";
import type { ChatMessage } from "../../transcript/transcript";

/* WORDS THE DOOR TURNED AWAY, held here until the sandbox's queue shows them. A refusal takes the message out of the
   turn's rows as it is said, and the queue gets it back only once the refused turn has closed, on another stream. On
   2026-12-28 (peak-bknq) that took over 20 seconds on a sandbox short of memory, and all that time the chat said "Your
   message was held" with the message nowhere. So from the refusal on, the words stand in this window's copy of the queue
   as the sandbox is about to hold them, and every reader of the queue draws them as held, with their presses. */

export interface HandedHost {
    readonly queue: Readonly<Ref<ConversationQueue | undefined>>;
    readonly messages: Readonly<Ref<readonly ChatMessage[]>>;
    // Whether this window follows a turn: the refused one, until its stream closes.
    readonly streaming: Readonly<Ref<boolean>>;
}

interface Handed {
    readonly message: QueuedMessage;
    // The queue's revision before the sandbox put them back, which moves it past this.
    readonly from: number;
}

// How long a press on these words waits for them before it is made anyway.
const PRESS_WAITS_MS = 60_000;

const asQueued = (row: Pick<TranscriptRow, "text" | "attachments" | "sentAt" | "speaker">, id: string): Omit<QueuedMessage, "revision"> => ({
    id,
    text: row.text,
    voice: row.speaker === undefined ? `person` : speakerVoice(row.speaker),
    queuedAt: row.sentAt ?? Date.now(),
    ...(row.attachments === undefined || row.attachments.length === 0 ? {} : { attachments: [...row.attachments] }),
});

// The row a refusal leaves where the queue holds the words (failure-rows.ts heldRow).
const turnsAway = (row: TranscriptRow): boolean => {
    const code = sandboxNoticeOf(row)?.code;
    return code === `memoryHeld` || code === `undelivered`;
};

export class HandedBack {
    // Every message the live turn carries, by id: what it opened on, and what was said into it.
    private readonly carried = new Map<string, Omit<QueuedMessage, "revision">>();
    private readonly entries = shallowRef<readonly Handed[]>([]);

    /** The conversation's queue with the words on their way back to it at its head, held as the sandbox will hold them. */
    readonly queue = computed((): ConversationQueue | undefined => {
        const queue = this.host.queue.value;
        const back = this.entries.value.filter(({ message }) => !this.queued(message.id)).map(({ message }) => message);
        return back.length === 0 ? queue : queueFromMessages([...back, ...(queue?.items ?? [])], queue?.revision ?? 0, `refused`);
    });

    constructor(private readonly host: HandedHost) {}

    /** A turn opens in this window, or is attached to: it carries nothing yet. */
    opened(): void {
        this.carried.clear();
    }

    /** What the turn opened here was sent with, ahead of the sandbox's own row for it. */
    carries(id: string, words: Pick<TranscriptRow, "text" | "attachments">): void {
        this.carried.set(id, asQueued(words, id));
    }

    /** Rows of the live turn, just drawn. The one that says it was turned away hands back every message no longer among them. */
    heard(rows: readonly TranscriptRow[]): void {
        for (const row of rows) {
            if (row.role === `user` && row.messageId !== undefined) {
                this.carried.set(row.messageId, asQueued(row, row.messageId));
            } else if (turnsAway(row)) {
                this.handBack();
            }
        }
    }

    /** Whether this message still waits for the sandbox to put it back in its queue. */
    holds(id: string): boolean {
        return this.entries.value.some(({ message }) => message.id === id);
    }

    /**
     * What a press that lets these words go, or books them, waits for: the refused turn closing, since the sandbox has them
     * back in its queue before it answers anything asked after that. Undefined where a press can be made now.
     */
    returned(): Promise<void> | undefined {
        return this.once(() => this.entries.value.length === 0 || !this.host.streaming.value);
    }

    /** What a press that names a message's revision waits for: the queue heard here. Undefined where it can be made now. */
    arrived(): Promise<void> | undefined {
        return this.once(() => this.entries.value.length === 0);
    }

    private once(is: () => boolean): Promise<void> | undefined {
        if (is()) {
            return undefined;
        }
        let stop = (): void => undefined;
        const settled = new Promise<void>((resolve) => {
            stop = watch(is, () => resolve(), { flush: `sync` });
        });
        return within(settled, PRESS_WAITS_MS, undefined).finally(() => stop());
    }

    private handBack(): void {
        const from = this.host.queue.value?.revision ?? 0;
        const back = [...this.carried.values()].filter(({ id }) => !this.drawn(id) && !this.holds(id));
        this.carried.clear();
        if (back.length === 0) {
            return;
        }
        const waiting = this.entries.value.length > 0;
        this.entries.value = [...this.entries.value, ...back.map((words) => ({ message: { ...words, revision: from + 1 }, from }))];
        if (!waiting) {
            this.letGoOnceTold();
        }
    }

    // Sync, as SendingList's: a queue that shows the words and one that lets them go can land in the same tick.
    private letGoOnceTold(): void {
        const stop = watch(
            () => this.entries.value.flatMap((entry) => this.standing(entry) ?? []),
            (left) => {
                if (left.length !== this.entries.value.length || left.some((entry, index) => entry !== this.entries.value[index])) {
                    this.entries.value = left;
                }
                if (left.length === 0) {
                    stop();
                }
            },
            { flush: `sync` },
        );
    }

    // These words while the sandbox does not speak for them again. It does once they went out as a turn, or its queue has
    // moved and shows them, or shows them gone though the refused turn is over (taken back elsewhere before this window
    // heard). A queue that moved while that turn still runs is from before they were put back, and says nothing of them.
    private standing(entry: Handed): Handed | undefined {
        const { message, from } = entry;
        const now = this.host.queue.value?.revision ?? 0;
        if (this.drawn(message.id)) {
            return undefined;
        }
        if (now <= from) {
            return entry;
        }
        return this.queued(message.id) || !this.host.streaming.value ? undefined : { message, from: now };
    }

    private queued(id: string): boolean {
        return this.host.queue.value?.items.some((item) => item.id === id) === true;
    }

    private drawn(id: string): boolean {
        return this.host.messages.value.some((message) => message.role === `user` && message.messageId === id);
    }
}
