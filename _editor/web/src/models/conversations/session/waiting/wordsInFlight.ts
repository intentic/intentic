import { within } from "@intentic/base/async";
import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ConversationQueue, MessageReceipt, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { speakerVoice } from "@intentic/sandbox-contract/schemas/speaker";
import { computed, effectScope, type Ref, shallowRef, watch } from "vue";
import { uuid } from "../../../../lib/uuid";
import { queueFromMessages, withoutMessage } from "../../drafts/bookings";
import type { TurnBooking } from "../../drafts/sendLater";
import type { HeardQueue } from "./heardQueue";

/* WORDS BETWEEN PLACES. A message is drawn by the transcript once a turn has it, and by the conversation's queue while it
   waits. On its way from one to the other the sandbox says so on two streams that do not keep step, and for that while the
   words were nowhere: they vanished from the composer and showed up seconds later on a loaded sandbox. On 2026-10-28
   (snug-condor-4nbi) that read as never sent, and the person sent them again.

   This is the one list of them, whichever way they are going, and one rule ends an entry: the transcript or the queue
   shows the words. The rule runs in the same tick as the write that shows them (a queue that shows them and one that lets
   them go can land together), so nothing is drawn twice and nothing blinks. With nothing in flight nothing is watched, so a
   streamed frame costs nothing here. Where the words then stand among everything else that waits is chatFoot.ts's. */

/**
 * `leaving`: sent, not answered for yet. `released`: a press let them go from the queue, not answered for yet. `queued`: the
 * sandbox put them in the queue, not heard here. `taken`: a turn has them.
 */
export type Standing = `leaving` | `released` | `queued` | `taken`;

export interface SentWords {
    /** Names the entry from the press on; the message id comes later, once the send has minted it. */
    readonly key: string;
    readonly messageId: string | undefined;
    readonly text: string;
    readonly attachments: readonly string[];
    readonly sentAt: number;
    readonly standing: Standing;
    /** What they wait for, for words booked for later. */
    readonly booking: TurnBooking | undefined;
    /** They stood here already, as a bubble or a waiting message: these never fade in, since they never left. */
    readonly stood: boolean;
    /** Words that left the queue together go together: one turn joins them in one row, which names only the first. */
    readonly together: string;
}

/* WORDS THE DOOR TURNED AWAY. A refusal takes the message out of the turn's rows as it is said, and the queue gets it back
   only once the refused turn has closed. On 2026-12-28 (peak-bknq) that took over 20 seconds on a sandbox short of memory,
   and all that time the chat said "Your message was held" with the message nowhere. So from the refusal on they stand in
   this window's copy of the queue as the sandbox is about to hold them, with their presses. */
interface ReturningWords {
    readonly message: QueuedMessage;
    /** The queue's revision before the sandbox put them back, which moves it past this. */
    readonly from: number;
}

type WaitingWords = Pick<QueuedMessage, "id" | "text" | "attachments">;

interface InFlight {
    readonly sent: readonly SentWords[];
    readonly returning: readonly ReturningWords[];
}

/** What this window shows of the conversation, as far as words in flight go. */
interface Shown {
    readonly queue: ConversationQueue | undefined;
    /** The ids of the messages the transcript draws. */
    readonly drawn: ReadonlySet<string>;
    /** Whether this window follows a turn: for returning words the refused one, until its stream closes. */
    readonly streaming: boolean;
}

const holds = (queue: ConversationQueue | undefined, id: string): boolean => queue?.items.some((item) => item.id === id) === true;

// Returning words while the sandbox does not speak for them again. It does once they went out as a turn, or its queue has
// moved and shows them, or shows them gone though the refused turn is over (taken back elsewhere before this window
// heard). A queue that moved while that turn still runs is from before they were put back, and says nothing of them.
const stillReturning = (words: ReturningWords, { queue, drawn, streaming }: Shown): readonly ReturningWords[] => {
    const now = queue?.revision ?? 0;
    if (drawn.has(words.message.id)) {
        return [];
    }
    if (now <= words.from) {
        return [words];
    }
    return holds(queue, words.message.id) || !streaming ? [] : [{ ...words, from: now }];
};

/** What is still in flight, given what this window shows now. */
const stillInFlight = ({ sent, returning }: InFlight, shown: Shown): InFlight => {
    const back = returning.flatMap((words) => stillReturning(words, shown));
    const waits = (id: string): boolean => holds(shown.queue, id) || back.some(({ message }) => message.id === id);
    // Released words are in the queue until a turn has them, so there it says nothing: only their row does.
    const seen = ({ messageId, standing }: SentWords): boolean =>
        messageId !== undefined && (shown.drawn.has(messageId) || (standing !== `released` && waits(messageId)));
    const landed = new Set(sent.filter(seen).map(({ together }) => together));
    return { sent: sent.filter(({ together }) => !landed.has(together)), returning: back };
};

const answeredFor = ({ standing }: SentWords): boolean => standing === `queued` || standing === `taken`;

const sameEntries = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((entry, index) => entry === b[index]);

/**
 * How long words the sandbox took wait to be shown here before they go anyway: a row this window never draws (a turn it does
 * not follow, a conversation rewound elsewhere) must not leave them standing. Long, since a sandbox short of memory took
 * over 20 seconds to start a turn (peak-bknq, 2026-12-28); never counted while the sandbox is away, when nothing could show them.
 */
export const SHOWN_WITHIN_MS = 60_000;

// How long a press on returning words waits for them before it is made anyway.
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

interface InFlightHost {
    readonly queue: Pick<HeardQueue, "value">;
    readonly prompts: Readonly<Ref<readonly string[]>>;
    readonly streaming: Readonly<Ref<boolean>>;
    readonly away: () => boolean;
}

export class WordsInFlight {
    private readonly sentWords = shallowRef<readonly SentWords[]>([]);
    private readonly returningWords = shallowRef<readonly ReturningWords[]>([]);

    // Every message the live turn carries, by id: what it opened on, and what was said into it.
    private readonly carried = new Map<string, Omit<QueuedMessage, "revision">>();

    private unwatch: (() => void) | undefined;
    private patience: ReturnType<typeof setTimeout> | undefined;

    /** Words sent that nothing else on screen says. */
    readonly sent: Readonly<Ref<readonly SentWords[]>> = this.sentWords;

    /** The conversation's queue with the words on their way back to it at its head, held as the sandbox will hold them, and without those let go. */
    readonly queue = computed((): ConversationQueue | undefined => {
        const queue = this.host.queue.value;
        const back = this.returningWords.value.map(({ message }) => message).filter(({ id }) => !holds(queue, id));
        const whole = back.length === 0 ? queue : queueFromMessages([...back, ...(queue?.items ?? [])], queue?.revision ?? 0, `refused`);
        return this.sentWords.value.reduce((left, { standing, messageId }) => (standing === `released` ? withoutMessage(left, messageId) : left), whole);
    });

    constructor(private readonly host: InFlightHost) {}

    /** Words just sent. */
    begin(text: string, attachments: readonly string[], booking?: TurnBooking): SentWords {
        const key = uuid();
        const words: SentWords = { key, messageId: undefined, text, attachments, sentAt: Date.now(), standing: `leaving`, booking, stood: false, together: key };
        this.put([...this.sentWords.value, words]);
        return words;
    }

    /** The id the words went out under, which the sandbox's row and queue name them by. */
    named(key: string, messageId: string): void {
        this.put(this.sentWords.value.map((words) => (words.key === key ? { ...words, messageId } : words)));
    }

    /** The sandbox answered for them: they stand until it shows them here. */
    took(key: string, delivered: MessageReceipt["delivered"]): void {
        this.put(this.sentWords.value.map((words) => (words.key === key ? { ...words, standing: delivered === `queued` ? `queued` : `taken` } : words)));
        this.wait();
    }

    /** Nothing more to say: handed back, gone to the outbox, or drawn some other way. */
    end(key: string): void {
        this.put(this.sentWords.value.filter((words) => words.key !== key));
    }

    /**
     * Words this window drew a moment ago as a bubble or a waiting message, now between places. A press's answer and the
     * roster both say they left, so words already standing are not drawn twice.
     */
    standOn(words: readonly WaitingWords[], standing: `queued` | `taken`): void {
        this.stand(words, standing);
        this.wait();
    }

    /**
     * Waiting words a press lets go. The sandbox answers it only once their turn has begun, and moves its queue twice before
     * that: no longer held, then taken. Drawn as it moved, they left for the composer's line of what waits and came back
     * (chalk-kzgm, 2026-12-29). So they are on their way from the press on, until `letWent` with what this answers.
     */
    letGo(words: readonly WaitingWords[]): string {
        return this.stand(words, `released`);
    }

    /** The press was answered, and the queue it left heard: what still waits in it waits there again, and a turn has the rest. */
    letWent(press: string): void {
        this.put(this.sentWords.value.map((words) => (words.together === press ? { ...words, standing: `taken` } : words)));
        this.wait();
    }

    private stand(words: readonly WaitingWords[], standing: Exclude<Standing, "leaving">): string {
        const already = new Set(this.sentWords.value.map(({ messageId }) => messageId));
        const together = uuid();
        const moved = words
            .filter(({ id }) => !already.has(id))
            .map(({ id, text, attachments }): SentWords => {
                return { key: uuid(), messageId: id, text, attachments: attachments ?? [], sentAt: Date.now(), standing, booking: undefined, stood: true, together };
            });
        if (moved.length > 0) {
            this.put([...this.sentWords.value, ...moved]);
        }
        return together;
    }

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
        return this.returningWords.value.some(({ message }) => message.id === id);
    }

    /**
     * What a press that lets returning words go, or books them, waits for: the refused turn closing, since the sandbox has
     * them back in its queue before it answers anything asked after that. Undefined where a press can be made now.
     */
    returned(): Promise<void> | undefined {
        return this.once(() => this.returningWords.value.length === 0 || !this.host.streaming.value);
    }

    /** What a press that names a message's revision waits for: the queue heard here. Undefined where it can be made now. */
    arrived(): Promise<void> | undefined {
        return this.once(() => this.returningWords.value.length === 0);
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
        const drawn = new Set(this.host.prompts.value);
        const back = [...this.carried.values()].filter(({ id }) => !drawn.has(id) && !this.holds(id));
        this.carried.clear();
        this.put(this.sentWords.value, [...this.returningWords.value, ...back.map((words) => ({ message: { ...words, revision: from + 1 }, from }))]);
    }

    // The one write to both lists: whatever is shown by now is left out of it, and the watch runs only while something is left.
    private put(sent: readonly SentWords[], returning: readonly ReturningWords[] = this.returningWords.value): void {
        const { queue, prompts, streaming } = this.host;
        const left = sent.length + returning.length === 0 ? { sent, returning } : stillInFlight({ sent, returning }, { queue: queue.value, drawn: new Set(prompts.value), streaming: streaming.value });
        if (!sameEntries(left.returning, this.returningWords.value)) {
            this.returningWords.value = left.returning;
        }
        if (!sameEntries(left.sent, this.sentWords.value)) {
            this.sentWords.value = left.sent;
        }
        if (left.sent.length + left.returning.length === 0) {
            this.unwatch?.();
            this.unwatch = undefined;
            clearTimeout(this.patience);
        } else if (this.unwatch === undefined) {
            // Detached: a send made inside a component's own setup must not end with it.
            const scope = effectScope(true);
            this.unwatch = () => scope.stop();
            scope.run(() => watch([() => queue.value, prompts, streaming], () => this.put(this.sentWords.value), { flush: `sync` }));
        }
    }

    // Counted from the last words taken, so one timer serves them all.
    private wait(): void {
        clearTimeout(this.patience);
        if (this.sentWords.value.some(answeredFor)) {
            this.patience = setTimeout(() => {
                if (this.host.away()) {
                    this.wait();
                    return;
                }
                this.put(this.sentWords.value.filter((words) => !answeredFor(words)));
            }, SHOWN_WITHIN_MS);
        }
    }
}
