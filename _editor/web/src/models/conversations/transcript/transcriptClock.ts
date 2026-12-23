import type { TranscriptRequests, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { useTouchMotion } from "@intentic/ui/motion";
import { computed, type ComputedRef, ref, shallowRef } from "vue";
import { recordPerf } from "../../../app/perf/perf";
import type { ChatMessage } from "./transcript";
import {
    appendMessage,
    applyPatch,
    attachRun,
    emptyTranscriptState,
    flushPending,
    mergeRecorded,
    positioned,
    readRows,
    rebuildKeeping,
    revealPending,
    type TranscriptState,
} from "./transcriptState";
import type { AttachEntry, AttachHead, TurnContext } from "../../../client/sandbox/streams/turnStream";

// The transcript as it's being written: state, the clock deciding when an entry shows, and every write to it, unified
// because buffering makes the writes non-independent, a notice appended without applying pending patches first would
// read as the agent still working. Row meaning is decided by the daemon; this owns only state, timing, and ordering.

// Runs on this window's own frames: a floating chat is its own window (composables/floating.ts), so the clock and the
// entries it drives always share one window's paint cycle.

// Bounds the lag when nothing is painting (a minimized window), so the clock doesn't stay armed forever.
const CLOCK_FALLBACK_MS = 120;

// A touch screen's clock ticks at most every other frame. Each tick is one write that every derived view of the chat
// re-reads and one render of its column, and a phone's CPU pays for that in a large share of its frame; at 30 writes a
// second the typing still reads as typing (each tick reveals a share of what is buffered, not a fixed count), and half
// the frames are left for the reader's own taps and scrolls.
const TOUCH_TICK_MS = 32;

/* WHAT A LINE THIS WINDOW DRAWS ITSELF STANDS FOR, said by whoever draws it. `happened`: something did (a stop, a
   rewind, a turn that did not resume), true for every window and every reload, so it is mirrored like the record's own
   rows. `upcoming`: what this window's next send will do (the "switched" divider while its pick is unsent, Auto still
   picking a model), true only here and only until that send, so it is never mirrored (ChatMessage.upcoming). A divider
   one window drew for its own stale picks once reached another through the mirror as a switch nobody made (2026-10-28). */
export type NoticeStanding = `happened` | `upcoming`;

export class TranscriptClock {
    // shallowRef, not ref: transitions replace the whole object; nothing ever mutates through `state.value`.
    private readonly state = shallowRef<TranscriptState>(emptyTranscriptState);

    readonly messages: ComputedRef<readonly ChatMessage[]> = computed(() => this.state.value.messages);

    // The row the live run last wrote words into (TranscriptState.writing).
    readonly writing: ComputedRef<number | undefined> = computed(() => this.state.value.writing);

    // No frame handle kept; an idle tick just returns. The fallback timer is held so it can't fire twice.
    private clockArmed = false;
    private clockFallback: ReturnType<typeof setTimeout> | undefined;
    // When the last tick with work ran, for the touch screen's spacing (TOUCH_TICK_MS).
    private lastTick = 0;
    private readonly touch = useTouchMotion();

    // Whether this transcript is visible; unwatched, a batch settles whole rather than typing. Default true.
    readonly watched = ref(true);

    // How many panes draw this transcript now (usePaneAttach), focused or not. Unlike `watched`, which reads true for a
    // chat no pane ever drew, this says nobody is looking: where streams are rationed, a run drawn here takes the stream
    // of one that is not (streamBudget.ts StreamClaim).
    readonly panes = ref(0);

    // Entries awaiting the next tick, paired with their turn since the buffer outlives any one stream.
    private readonly inbox: { readonly entry: AttachEntry; readonly turn: TurnContext; readonly replay: boolean }[] = [];

    // Runs the conversation's side effect per entry, in arrival order; told if it's a replay, so it applies once.
    constructor(private readonly applied: (entry: AttachEntry, turn: TurnContext, replay: boolean) => void) {}

    // Buffers for the next tick rather than applying immediately, so a burst costs one render, not one apiece. The
    // transition-to-consequence ordering is `tick`'s to keep exact.
    push(entry: AttachEntry, turn: TurnContext, replay = false): void {
        this.inbox.push({ entry, turn, replay });
        this.schedule();
    }

    // Runs a tick on the next paint, unless one is already owed. Only schedules while there's work, buffered entries or
    // pending text, so an idle conversation holds no timer.
    private schedule(): void {
        if (this.clockArmed) {
            return;
        }
        this.clockArmed = true;
        this.clockFallback = setTimeout(() => this.tick(), CLOCK_FALLBACK_MS);
        globalThis.requestAnimationFrame(() => this.tick());
    }

    // Applies the buffer to `from`, pure; the caller decides the ending, since a tick and a settle finish differently.
    // Order-dependent, so patches cannot be merged; this saves a render per entry, not a rebuild.
    private foldInbox(from: TranscriptState): {
        readonly state: TranscriptState;
        readonly applied: readonly { readonly entry: AttachEntry; readonly turn: TurnContext; readonly replay: boolean }[];
    } {
        const batch = this.inbox.splice(0, this.inbox.length);
        let state = from;
        for (const { entry } of batch) {
            if (entry.kind === `patch`) {
                state = applyPatch(state, entry.patch, this.watched.value);
            }
        }
        return { state, applied: batch };
    }

    // Hands a fold's entries to the conversation in arrival order, since state that spans entries (a provider_retry and
    // its answer) can land in one batch.
    private runApplied(applied: ReturnType<TranscriptClock[`foldInbox`]>[`applied`]): void {
        for (const { entry, turn, replay } of applied) {
            this.applied(entry, turn, replay);
        }
    }

    // One paint's work: apply entries that arrived since the last tick, then reveal the typewriter's next slice, in one
    // write to `state.value`.
    private tick(): void {
        this.clockArmed = false;
        clearTimeout(this.clockFallback);
        // Work may already be drained by a catchUp or settle; an empty tick is cheaper than cancellation bookkeeping.
        if (this.inbox.length === 0 && this.state.value.pending === undefined) {
            return;
        }
        // Measured by hand, not trackPerf: this runs every paint and can't afford a closure and a promise per tick.
        const from = performance.now();
        // Too soon after the last on a touch screen: the work waits for the next frame, and nothing is lost meanwhile.
        if (this.touch.value && from - this.lastTick < TOUCH_TICK_MS) {
            this.schedule();
            return;
        }
        this.lastTick = from;
        const { state, applied } = this.foldInbox(this.state.value);
        const folded = performance.now();
        // Reveals against the state the fold just produced, so one write carries both jobs (see `watched`).
        const next = state.pending === undefined ? state : this.watched.value ? revealPending(state) : flushPending(state);
        this.state.value = next;
        if (applied.length > 0) {
            recordPerf(`chat.frame`, folded - from, { frames: applied.length, messages: next.messages.length });
        }
        if (next !== state) {
            recordPerf(`chat.type`, performance.now() - folded, { messages: next.messages.length });
        }
        this.runApplied(applied);
        // Text still buffered keeps the clock running; so do entries that landed during the tick itself.
        if (this.state.value.pending !== undefined || this.inbox.length > 0) {
            this.schedule();
        }
    }

    // Brings the transcript current off the clock, without disturbing the typewriter: still-revealing text keeps
    // revealing. User-clock writes call this first, so they can't overtake entries already arrived.
    catchUp(): void {
        const { state, applied } = this.foldInbox(this.state.value);
        this.state.value = state;
        this.runApplied(applied);
        if (this.state.value.pending !== undefined) {
            this.schedule();
        }
    }

    // Finishes the transcript: buffered entries applied, the typewriter drained not animated, in one write, so
    // downstream never reads a torn transcript. Applied even on abort, since they already arrived.
    settle(): void {
        const { state, applied } = this.foldInbox(this.state.value);
        this.state.value = flushPending(state);
        this.runApplied(applied);
    }

    // Applies buffered entries before `next`; otherwise a Stop's notice could land above patches that already arrived,
    // reading as the agent still working. Free when the buffer is already empty.
    write(next: (state: TranscriptState) => TranscriptState): void {
        this.catchUp();
        this.state.value = next(this.state.value);
    }

    // Stamps a user bubble's sentAt at append time, since append is when it was sent, unless the caller already set
    // one. Not in the transitions: rebuild/adopt pour whole transcripts through those and would re-stamp restored
    // messages.
    append(message: Omit<ChatMessage, "id">): number {
        const id = this.state.value.nextId;
        const stamped = message.role === `user` && message.sentAt === undefined ? { ...message, sentAt: Date.now() } : message;
        this.write((state) => appendMessage(state, stamped));
        return id;
    }

    // Muted line written on the user's clock; local, since a fork must exclude only rows this window drew. Every caller
    // says what it is (NoticeStanding): a line about this window's next send must never read, anywhere else, as history.
    // `switched` marks a composer's switch to another account, provider or loop, which ends the refusals above it
    // (chatIncidents.ts).
    notice(text: string, standing: NoticeStanding, extra?: Pick<ChatMessage, "noticeAction" | "noticeWait" | "switched">): number {
        const row = { role: `notice`, text, local: true, ...extra } as const;
        return this.append(standing === `upcoming` ? { ...row, upcoming: true } : row);
    }

    // Freezes a card the instant the daemon accepts it, closing the gap before the matching `resolved` patch arrives,
    // so its buttons aren't offered a second time.
    attachCard(id: number, cards: TranscriptRequests): void {
        this.write((state) => ({
            ...state,
            messages: state.messages.map((message) => (message.id === id ? { ...message, ...cards } : message)),
        }));
    }

    // Flushes the buffer first, so a patch from an earlier attach can't land on rows that just replaced its target.
    // `drawn` is the bubble this window drew ahead of the head, replaced in place.
    attachRun(head: AttachHead, drawn?: number): void {
        this.catchUp();
        this.state.value = attachRun(this.state.value, head, drawn);
    }

    // Rewords a bubble THIS window drew for a send the daemon hasn't heard yet: an errand's opening becomes its whole
    // prompt once composed. Refuses a row carrying a `run` stamp, whose words are the daemon's.
    reword(id: number, text: string): void {
        this.write((state) => ({
            ...state,
            messages: state.messages.map((message) => (message.id === id && message.run === undefined ? { ...message, text } : message)),
        }));
    }

    // Names a bubble THIS window drew by the id its words go out under, which the daemon's row for them carries too. The
    // `drawn` handle a send keeps is this window's alone and gone on a reload, while the bubble may already be in the
    // mirror; named, the run's head or the record still finds it as their own prompt (transcriptState.ts sentPrompt).
    // Named before the words leave, so a mirror written meanwhile already holds the name. Returns the id it named.
    nameSent(id: number, messageId: string): string {
        this.write((state) => ({
            ...state,
            messages: state.messages.map((message) => (message.id === id && message.run === undefined && message.rowId === undefined ? { ...message, messageId } : message)),
        }));
        return messageId;
    }

    /**
     * Drops a bubble THIS window drew for a send the daemon never accepted. Refuses any row carrying a `run` stamp:
     * the daemon addresses those by index, so deleting one here lands every later patch on the wrong row.
     */
    dropLocal(id: number): void {
        const bubble = this.messages.value.find((message) => message.id === id);
        if (bubble === undefined || bubble.run !== undefined) {
            return;
        }
        this.state.value = { ...this.state.value, messages: this.state.value.messages.filter((message) => message.id !== id) };
    }

    // Replaces the transcript with rows that carry no ids of their own (a branch's inherited turns, the daemon's
    // record), keeping unchanged objects and the ids of rows that are the same row (rebuildKeeping). Unmatched rows get
    // fresh ids. Nothing stays attached afterward. `from` is where the rows start in the daemon's record, for rows read
    // from it: each then knows its place there (ChatMessage.at).
    rebuild(rows: readonly TranscriptRow[], from?: number): void {
        this.state.value = rebuildKeeping(this.state.value.messages, from === undefined ? readRows(rows) : positioned(rows, from));
    }

    // Adds what the daemon's record gained past `afterRow` (the row this window's cursor named), from position `from`:
    // rows it already holds take their recorded copies in place, the rest go in below the record's last (mergeRecorded).
    // False, with nothing changed, when that row is no longer held here; a whole page is then the way to catch up.
    mergeRecord(rows: readonly TranscriptRow[], from: number, afterRow: string): boolean {
        this.catchUp();
        const merged = mergeRecorded(this.state.value, positioned(rows, from), afterRow);
        if (merged === undefined) {
            return false;
        }
        this.state.value = merged;
        return true;
    }

    // Puts an older page above what's drawn; every standing message keeps its id and position, safe mid-stream. New ids
    // allocate above the current high-water mark, keeping the allocator monotonic and collision-free. `from` is where
    // the page starts in the daemon's record.
    prepend(rows: readonly TranscriptRow[], from?: number): void {
        const state = this.state.value;
        const placed = from === undefined ? readRows(rows) : positioned(rows, from);
        const older = placed.reduce((built, row) => appendMessage(built, row), { ...emptyTranscriptState, nextId: state.nextId });
        this.state.value = {
            ...state,
            messages: [...older.messages, ...state.messages],
            nextId: older.nextId,
            // Every row moved down by the page just inserted above it, so a live run's patch cursor moves with them.
            ...(state.attached === undefined ? {} : { attached: { ...state.attached, base: state.attached.base + older.messages.length } }),
        };
    }

    // Words waiting to send (ChatMessage.unsent): the bubble this window drew for them marks them so, under the id they
    // go out with; one drawn afresh where none stands (a reload that lost the mirror). Returns the bubble's id.
    holdUnsent(message: Pick<ChatMessage, "text" | "attachments" | "messageId" | "sentAt">, bubble?: number): number {
        const held = this.messages.value.find((standing) => standing.id === bubble || (standing.unsent === true && standing.messageId === message.messageId));
        if (held === undefined) {
            return this.append({ role: `user`, ...message, local: true, unsent: true });
        }
        this.write((state) => ({
            ...state,
            messages: state.messages.map((standing) => (standing === held ? { ...standing, messageId: message.messageId, local: true, unsent: true } : standing)),
        }));
        return held.id;
    }

    // The bubble standing for words waiting under `messageId`, if one is drawn.
    unsentBubble(messageId: string): ChatMessage | undefined {
        return this.messages.value.find((message) => message.unsent === true && message.messageId === messageId);
    }

    // Words waiting to send kept through a redraw, which otherwise keeps only the record's rows: at the end, under their
    // own id, unless still there.
    keepUnsent(message: ChatMessage): void {
        const state = this.state.value;
        if (state.messages.some((held) => held.id === message.id)) {
            return;
        }
        this.state.value = { ...state, messages: [...state.messages, message], nextId: Math.max(state.nextId, message.id + 1) };
    }

    // The words went out: their bubble is an ordinary sent bubble again, which the run's head (or a drop) takes from here.
    sentUnsent(id: number): void {
        this.write((state) => ({
            ...state,
            messages: state.messages.map((message) => {
                if (message.id !== id || message.unsent !== true) {
                    return message;
                }
                const { unsent: _sent, local: _drawn, ...sent } = message;
                return sent;
            }),
        }));
    }

    // Keeps existing ids from the local mirror; the allocator resumes above them so a notice can't collide.
    adopt(messages: readonly ChatMessage[]): void {
        this.state.value = { ...emptyTranscriptState, messages, nextId: Math.max(0, ...messages.map((message) => message.id)) + 1 };
    }
}
