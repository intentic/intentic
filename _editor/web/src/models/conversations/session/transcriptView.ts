import { readRow } from "@intentic/sandbox-contract/events/arrivals/read-row";
import type { EditorContext } from "@intentic/sandbox-contract/schemas/agent";
import { isAwaitingDecision, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { useDevice } from "@intentic/ui";
import { basename } from "@intentic/ui/path";
import { t } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { trackPerf } from "../../../app/perf/perf";
import { uuid } from "../../../lib/uuid";
import { whenIdle } from "../../../lib/whenIdle";
import { orRefusal, SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import type { AttachEntry, TurnContext } from "../../../client/sandbox/streams/turnStream";
import { invalidateAgentTranscript, olderTranscriptPage, PHONE_TURNS, type TranscriptPagePrompt } from "../transcript/agentTranscript";
import { type ChatAttachment, type ChatMessage, lastTurns, recordedRows, withCancelledCards } from "../transcript/transcript";
import { type RecordCursor, recordCursor } from "../transcript/transcriptState";
import { dropTranscript, mirrorKeyOf, readTranscript, saveTranscript } from "../transcript/transcriptCache";
import { type NoticeStanding, TranscriptClock } from "../transcript/transcriptClock";
import { everyOf, firstWhere, runningTotal } from "../transcript/transcriptScan";
import type { PendingAttachment } from "../../../features/chat/drafts/useChatAttachments";
import type { TurnFailures } from "../endings/turnFailures";
import type { Conversation } from "./conversation";
import type { TurnClient } from "./turnClient";
import type { TurnBooking } from "../drafts/sendLater";

// One conversation's transcript as a reader sees it: the rows and their clock (TranscriptClock), the pages above them,
// the local mirror a reopened tab paints from, and the three ways back into it — fork, rewind, edit. What a turn's
// entries mean beyond the rows is the conversation's (`applied`); this unit never starts a turn of its own.

// Why the daemon would not go back, by its answer: a turn holds the conversation, or the message clicked is no longer
// where it was, since another window rewound or a turn ran after this one read it; anything else, no saved state.
const rewindRefusal = (status: number): string => {
    if (status === 409) {
        return t(`chat.transcriptView.rewindBusy`);
    }
    return status === 412 ? t(`chat.transcriptView.rewindMovedOn`) : t(`chat.transcriptView.rewindGone`);
};

// A read of the conversation still owed an answer: `reconnecting` while one sent after a long sleep is out, `failed`
// once one did not answer.
export type TranscriptRefresh = { readonly kind: `reconnecting` } | { readonly kind: `failed`; readonly reason?: string };

// What an edit and a rewind need from the conversation around the transcript. A redraw, a rewind and a placed answer each
// take back the error line and a crashed turn's failure together: the turn that failed is no longer the last word.
export type TranscriptHost = Pick<Conversation, "conversationId" | "box" | "draft" | "attachments" | "error" | "session"> & {
    readonly turn: Pick<TurnClient, "streaming" | "liveRun" | "say" | "schedule">;
    readonly failures: Pick<TurnFailures, "crashed">;
};

// A notice row as standing for what it is now; no standing given leaves it as it was.
const standingAs = (message: ChatMessage, standing: NoticeStanding | undefined): ChatMessage => {
    if (standing === undefined) {
        return message;
    }
    const { upcoming: _was, ...row } = message;
    return standing === `upcoming` ? { ...row, upcoming: true } : row;
};

const NOTHING_DOOMED: ReadonlySet<number> = new Set();

// Zero is outside TranscriptClock's allocator (its first row is 1), so page context cannot collide with a record row.
const contextPrompt = (prompt: TranscriptPagePrompt | undefined): ChatMessage | undefined =>
    prompt === undefined ? undefined : { ...readRow(prompt.row), id: 0, at: prompt.from };

// Whether anything but notices follows the row at `index`: a notice says what happened to a turn, never that one ran.
const answeredBelow = (messages: readonly ChatMessage[], index: number): boolean => messages.slice(index + 1).some((message) => message.role !== `notice`);

export class TranscriptView extends TranscriptClock {
    // True while a transcript read is in flight and nothing is painted, so the panel shows loading instead.
    readonly loading = ref(false);
    // How the last read of this conversation from the sandbox went, said beside whatever is painted rather than as the
    // error line: asked again after a long sleep and not answered yet, or not answered (with why, when known). Undefined
    // once a read answers (useChat-sessions).
    readonly refresh = ref<TranscriptRefresh | undefined>();
    // Position of the oldest drawn message, and whether more sits above it; passed back as `before` to page further.
    readonly historyFrom = ref(0);
    readonly historyMore = ref(false);
    // The prompt above a page cut through its answer. Drawn with the first visible turn, but kept out of `messages`:
    // it is not contiguous with them, so the record cursor, mirrors and fork cuts keep addressing only the page's rows.
    readonly historyPrompt = ref<ChatMessage>();
    // A page of older turns is loading; unlike `loading`, which blanks the whole transcript instead of appending.
    readonly loadingOlder = ref(false);

    // Each reading below is over every row and asked on every frame of a streamed turn, so each reads only the rows
    // changed since its last read (transcriptScan.ts).
    private readonly firstAwaiting = firstWhere<ChatMessage>(isAwaitingDecision);
    private readonly firstPlan = firstWhere<ChatMessage>((message) => message.plan?.status === `pending`);
    private readonly firstAsk = firstWhere<ChatMessage>((message) => message.question?.status === `pending` || message.pageAsk?.status === `pending`);
    private readonly costTotal = runningTotal<ChatMessage>((message) => message.usage?.costUsd ?? 0);
    private readonly inputTotal = runningTotal<ChatMessage>((message) => message.usage?.inputTokens ?? 0);
    private readonly outputTotal = runningTotal<ChatMessage>((message) => message.usage?.outputTokens ?? 0);
    private readonly everyPrompt = everyOf<ChatMessage, string>((message) => (message.role === `user` ? message.messageId : undefined));

    // True while a turn is parked on a card; the turn still streams, but the composer shows Send, not Stop.
    readonly awaitingDecision = computed(() => this.firstAwaiting(this.messages.value) !== undefined);

    // Message carrying a plan awaiting decision, if any; routes feedback into a plan rejection instead of a fresh turn.
    readonly pendingPlanMessage = computed(() => this.firstPlan(this.messages.value));

    // Message carrying a question or a page awaiting its answer, if any; the composer's words answer it (composerSend).
    readonly pendingAskMessage = computed(() => this.firstAsk(this.messages.value));

    // The ids of the messages drawn here, oldest first: what says words sent from here have arrived (wordsInFlight.ts). The
    // same array until one comes or goes, so whoever reads it sleeps through a streamed answer.
    readonly prompts = computed(() => this.everyPrompt(this.messages.value));

    // Lifetime accounting summed off the rows on screen; the daemon's registry is the cross-device authoritative total.
    readonly costUsd = computed(() => this.costTotal(this.messages.value));
    readonly inputTokens = computed(() => this.inputTotal(this.messages.value));
    readonly outputTokens = computed(() => this.outputTotal(this.messages.value));

    // Message being re-asked, keyed by id; disarmed by any transcript replacement, since ids repeat across transcripts.
    readonly editing = ref<{ readonly id: number; readonly restore: string; readonly attachments: readonly PendingAttachment[] } | undefined>();

    // The ids an armed edit would drop, from the edited message down; by id, since ids survive a streaming rebuild.
    // Nothing armed reads no rows and hands back the same empty set, so a streamed frame leaves the rows' memo keys alone.
    readonly doomed = computed<ReadonlySet<number>>(() => {
        const id = this.editing.value?.id;
        if (id !== undefined && this.historyPrompt.value?.id === id) {
            return new Set([id, ...this.messages.value.map((message) => message.id)]);
        }
        const from = id === undefined ? -1 : this.messages.value.findIndex((message) => message.id === id);
        return from < 0 ? NOTHING_DOOMED : new Set(this.messages.value.slice(from).map((message) => message.id));
    });

    // Whether the armed edit takes back anything the prompt got: a reply, a card, a later prompt. Only notices under it
    // (a refused attempt, a switched account) is a prompt that never started a turn, so the send is a plain edit of it,
    // with no answer to keep a copy of and nothing to name as replaced.
    readonly editAnswered = computed(() => {
        const id = this.editing.value?.id;
        const prompt = this.historyPrompt.value;
        const drawn = prompt === undefined ? this.messages.value : [prompt, ...this.messages.value];
        const from = id === undefined ? -1 : drawn.findIndex((message) => message.id === id);
        return from >= 0 && answeredBelow(drawn, from);
    });

    // `applied` hears every entry after its rows landed, in arrival order (TranscriptClock).
    constructor(
        applied: (entry: AttachEntry, turn: TurnContext, replay: boolean) => void,
        private readonly host: TranscriptHost,
    ) {
        super(applied);
    }

    // Replaces one notice's words in place, so a wait and its outcome are one row rather than two. A `standing` says what
    // the row stands for from then on (NoticeStanding): a wait was this window's alone, its outcome is history.
    rewordNotice(noticeId: number, text: string, extra?: Pick<ChatMessage, "noticeWait">, standing?: NoticeStanding): void {
        this.write((state) => ({
            ...state,
            messages: state.messages.map((message) => (message.id === noticeId ? standingAs({ ...message, text, ...extra }, standing) : message)),
        }));
    }

    // Mirror the settled transcript locally so reopening paints from disk rather than waiting on the sandbox.
    // `authoritative` is the daemon's own replay, which may shrink the mirror; anything else is this window's view.
    // Written when the page is idle, once for however many boundaries asked meanwhile: the write structured-clones up
    // to 300 rows on the main thread, and it was landing on the same frames as a turn's end and a chat's open. What is
    // written is the transcript as it stands then, which is the newest there is.
    // A live run's rows are never mirrored (transcriptCache.ts settledMirror): `leftRunning` names a run this window stopped
    // following before it ended, and the run it still follows when the write lands is left out as well.
    private persistQueued = false;
    private persistAuthoritative = false;
    private persistLeftRunning: string | undefined;
    persist(authoritative = false, leftRunning?: string): void {
        this.persistAuthoritative ||= authoritative;
        this.persistLeftRunning ??= leftRunning;
        if (this.persistQueued) {
            return;
        }
        this.persistQueued = true;
        whenIdle(() => {
            const confirmed = this.persistAuthoritative;
            const open = this.persistLeftRunning ?? this.host.turn.liveRun.value;
            this.persistQueued = false;
            this.persistAuthoritative = false;
            this.persistLeftRunning = undefined;
            // Timed: an unconfirmed write may read the mirror back first (transcriptCache.ts).
            void trackPerf(`chat.persist`, { messages: this.messages.value.length, authoritative: confirmed }, () =>
                saveTranscript(mirrorKeyOf(this.host), this.messages.value, confirmed, open),
            );
        });
    }

    // Paint the locally cached transcript if there is one and nothing has rendered yet; returns whether it painted.
    // The daemon still reconciles and replaces this: a stale mirror costs a repaint and nothing more.
    async paintCached(): Promise<boolean> {
        if (this.messages.value.length > 0 || this.host.turn.streaming.value) {
            return false;
        }
        const cached = await readTranscript(mirrorKeyOf(this.host));
        // Re-checked after the await: a turn or reattach may have landed meanwhile; the live transcript always wins.
        if (cached === undefined || this.messages.value.length > 0 || this.host.turn.streaming.value) {
            return false;
        }
        // A phone paints the turns its record will open on, not the mirror's whole tail (agentTranscript.ts).
        const painted = useDevice().mobile.value ? lastTurns(cached, PHONE_TURNS) : cached;
        this.adopt(painted);
        // Paging back starts where the oldest row painted sits in the record, which each row read from it carries; a
        // mirror from before rows did leaves it to the record's first read, as it always was.
        const oldest = painted.find((message) => message.at !== undefined)?.at;
        if (oldest !== undefined) {
            this.historyFrom.value = oldest;
            this.historyMore.value = oldest > 0;
        }
        return true;
    }

    // Where this window's copy of the daemon's record ends, for the next read to carry on from (recordCursor).
    cursor(): RecordCursor | undefined {
        return recordCursor(this.messages.value);
    }

    // What the record gained since `cursor`, read forward from it: added where it belongs, leaving every row already
    // here (a live turn's included) where it is. False when this window no longer holds the row the cursor named, which
    // a whole read mends. Mirrored, as any of the daemon's answers is.
    mergeRecorded(rows: readonly TranscriptRow[], cursor: RecordCursor): boolean {
        this.catchUp();
        const before = this.messages.value;
        if (!this.mergeRecord(rows, cursor.after, cursor.afterRow)) {
            return false;
        }
        // Nothing gained can still take a finished run's leftover copies away, which the mirror would paint again.
        if (this.messages.value !== before) {
            this.persist(true);
        }
        return true;
    }

    // Redraw the rows of a transcript the daemon replayed, leaving every other conversation property alone; a restored
    // tab already carries its own session, title, provider, and isolation from the tab snapshot.
    restoreMessages(messages: readonly TranscriptRow[], page?: { readonly from: number; readonly more: boolean; readonly prompt?: TranscriptPagePrompt }): void {
        // A replayed record wears the same ids on different messages; an edit armed against the old one fails.
        this.editing.value = undefined;
        this.rebuild(messages, page?.from);
        this.historyPrompt.value = contextPrompt(page?.prompt);
        // The cursor moves with the redraw: a caller with no page to report leaves it at "this is all of it".
        this.historyFrom.value = page?.from ?? 0;
        this.historyMore.value = page?.more ?? false;
        this.host.error.value = null;
        this.host.failures.crashed.value = false;
        this.persist(true);
    }

    // The daemon's record was emptied under this transcript (Delete messages, models/conversations/memory/longLivedMemory.ts), so its
    // rows go here too, and with them every copy a later read would paint from: the mirror and the cached opening page.
    // Nothing else would ever empty it, since a redraw takes an empty record for absence and an empty mirror is never
    // written (replayStoredSession, saveTranscript). The session goes with them, as the daemon's did.
    async clearRecord(): Promise<void> {
        this.restoreMessages([]);
        this.host.session.value = undefined;
        invalidateAgentTranscript(this.host.conversationId, this.host.box.value);
        await dropTranscript(mirrorKeyOf(this.host));
    }

    // Page above what's drawn, for a reader at the top; rows are prepended, never rebuilt, so a live turn survives.
    // Not persisted locally: paging a long conversation would mirror the whole record to disk, page by page.
    async loadOlder(): Promise<void> {
        if (this.loadingOlder.value || !this.historyMore.value || this.historyFrom.value <= 0) {
            return;
        }
        this.loadingOlder.value = true;
        try {
            const page = await olderTranscriptPage(this.host.conversationId, this.historyFrom.value, this.host.box.value);
            if (page === `gone` || page.messages.length === 0) {
                // Nothing above after all: stop offering, rather than leaving a button that answers with nothing.
                this.historyMore.value = false;
                return;
            }
            this.prepend(page.messages, page.from);
            this.historyPrompt.value = contextPrompt(page.prompt);
            this.historyFrom.value = page.from;
            this.historyMore.value = page.more;
        } catch {
            // A tunnel hiccup on a manual read; the transcript is untouched, so retrying is the same press again.
        } finally {
            this.loadingOlder.value = false;
        }
    }

    // The rows above `index` of another transcript, as this one's opening; how many of them the daemon's record holds,
    // since rows this window drew locally are not the source's to copy.
    cutFrom(source: TranscriptView, index: number): number {
        const kept = source.messages.value.slice(0, index);
        // Without their places in the source's record: the branch's record is its own, read whole on its first read.
        this.rebuild(kept.map(({ at: _source, ...row }) => row));
        this.historyPrompt.value = undefined;
        return recordedRows(kept);
    }

    // Go back to a message: the daemon restores the checkpoint, drops later messages, and forgets the session.
    // `message.rewindIndex` addresses the daemon's transcript; the slice below is over the bubbles, with local notices.
    async rewindTo(message: ChatMessage, reason: "rewind" | "edit" = `rewind`): Promise<boolean> {
        const { rewindIndex: index, messageId } = message;
        const prompt = this.historyPrompt.value;
        const drawn = prompt === undefined ? this.messages.value : [prompt, ...this.messages.value];
        const bubble = drawn.indexOf(message);
        if (index === undefined || messageId === undefined || bubble < 0) {
            return false;
        }
        const rewound = await orRefusal(
            sandboxRpc.agent.rewind({ conversationId: this.host.conversationId, index, messageId }, { context: { at: this.host.box.value } }),
        );
        if (rewound instanceof SandboxHttpError) {
            this.host.error.value = rewindRefusal(rewound.status);
            return false;
        }
        const dropped = drawn.length - bubble;
        // An edit of a prompt that never got a turn changed no files and dropped no answer: the new words simply stand
        // where the old ones were, with nothing to say about it.
        const plainEdit = reason === `edit` && !answeredBelow(drawn, bubble);
        // The rebuild renumbers every bubble from zero, so an edit armed on one points elsewhere; disarmed here.
        this.editing.value = undefined;
        this.rebuild(drawn.slice(0, bubble).filter((candidate) => candidate !== prompt));
        this.historyPrompt.value = undefined;
        // Says what happened to the files, since a rewind changes the workspace with nothing else on screen showing it.
        // An edit says so in its own words, naming what the prompt replaced; a plain rewind keeps its own wording.
        if (!plainEdit) {
            this.notice(
                reason === `edit`
                    ? t(`chat.transcriptView.editedDropped`, { count: dropped }, dropped)
                    : t(`chat.transcriptView.wentBackDropped`, { count: dropped }, dropped),
                `happened`,
            );
        }
        this.host.session.value = undefined;
        this.host.error.value = null;
        this.host.failures.crashed.value = false;
        this.persist(true);
        return true;
    }

    // Aim the composer at a message already sent; nothing is destroyed or sent here (see `editing`).
    // Refused with no checkpoint: an edit whose files can't go back would reason about a workspace never produced.
    beginEdit(message: ChatMessage): boolean {
        if (message.role !== `user` || message.rewindIndex === undefined || (this.historyPrompt.value !== message && !this.messages.value.includes(message))) {
            return false;
        }
        this.editing.value = { id: message.id, restore: this.host.draft.value, attachments: this.host.attachments.value };
        this.host.draft.value = message.text;
        // The prompt's own files come back with it, already on disk, re-staged as finished chips with no `previewUrl`.
        this.host.attachments.value = (message.attachments ?? []).map((path): PendingAttachment => ({
            id: uuid(),
            name: basename(path),
            path,
            status: `done`,
            progress: 100,
        }));
        return true;
    }

    // Put draft and chips back to exactly what they were before the pencil; re-staged chips are not revoked, their
    // preview URLs still belong to the bubble on screen.
    cancelEdit(): void {
        const edit = this.editing.value;
        if (edit === undefined) {
            return;
        }
        this.host.draft.value = edit.restore;
        this.host.attachments.value = [...edit.attachments];
        this.editing.value = undefined;
    }

    // Spend the edit: rewind first, send only if it landed, since sending against unrewound files hits the wrong files.
    // The mode clears between the two, so the send appends to a transcript no longer drawing anything as doomed. No account
    // reading refuses it: the send is the confirmation, and the provider has the last word (composerIntent.ts). A `booking`
    // rewinds now all the same and books the replacement for then, where it waits as any scheduled send does.
    async submitEdit(text: string, attachments: readonly ChatAttachment[] = [], editorContext?: EditorContext, booking?: TurnBooking): Promise<boolean> {
        const edit = this.editing.value;
        if (edit === undefined) {
            return false;
        }
        const message = this.historyPrompt.value?.id === edit.id ? this.historyPrompt.value : this.messages.value.find((candidate) => candidate.id === edit.id);
        if (message === undefined) {
            // The row left the transcript under an open editor; nothing to edit, so the mode just ends.
            this.editing.value = undefined;
            this.host.error.value = t(`chat.transcriptView.messageGone`);
            return false;
        }
        if (!(await this.rewindTo(message, `edit`))) {
            return false;
        }
        this.editing.value = undefined;
        await (booking === undefined ? this.host.turn.say(text, attachments, editorContext) : this.host.turn.schedule(text, booking, attachments, editorContext));
        return true;
    }

    // Place words into the transcript as an assistant bubble, with no turn or reply; the daemon marks the row `placed`.
    // In a channel conversation the daemon carries the line out first, so a refusal here can mean it was unreachable.
    async placeAsAgent(text: string): Promise<boolean> {
        const placed = await orRefusal(sandboxRpc.agents.place({ id: this.host.conversationId, text }, { context: { at: this.host.box.value } }));
        if (placed instanceof SandboxHttpError) {
            this.host.error.value =
                placed.status === 409
                    ? t(`chat.transcriptView.placeBusy`)
                    : placed.status === 404
                      ? t(`chat.transcriptView.placeNoTurnYet`)
                      : t(`chat.transcriptView.placeFailed`, { reason: placed.message });
            return false;
        }
        // Under the id the record gave it, so the next read of the record finds this row rather than adding it again.
        const row: Omit<ChatMessage, "id"> = { role: `assistant`, text, placed: true };
        this.append(placed.rowId === undefined ? row : { ...row, rowId: placed.rowId });
        this.host.session.value = undefined;
        this.host.error.value = null;
        this.host.failures.crashed.value = false;
        this.persist(true);
        return true;
    }

    // The files moved under this conversation without it doing anything: a checkpoint was restored mid-chat.
    // Only a notice, not a truncation: the transcript is intact, only the disk moved.
    noteWorkspaceRestored(): void {
        this.notice(t(`chat.transcriptView.workspaceRestored`), `happened`);
        this.persist(true);
    }

    // Freeze whatever a stopped turn was parked on, so a cancelled card doesn't leave `awaitingDecision` wedged on a
    // turn that no longer exists.
    cancelPendingCards(): void {
        if (!this.awaitingDecision.value) {
            return;
        }
        this.write((state) => ({ ...state, messages: state.messages.map(withCancelledCards) }));
    }
}
