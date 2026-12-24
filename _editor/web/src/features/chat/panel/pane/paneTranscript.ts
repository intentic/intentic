import { useLoadingReveal } from "@intentic/ui/loading-reveal";
import { computed, type Ref } from "vue";
import { type ChatDeliverable, deliverablesByTurn, markdownWritesOf, pathsBeingWritten, withFilesStreaming, type WritingDraft } from "../../transcript/deliverables/deliverables";
import type { TranscriptRefresh } from "../../../../models/conversations/session/transcriptView";
import { attachedPathsOf, type ChatShot, shotsByTurn } from "../../transcript/shots/shots";
import {
    type ChatMessage,
    type ChatTurn,
    type ChecklistView,
    checklistViewsOf,
    cutsAboveOf,
    dayMarksOf,
    forkCutsOf,
    liveBubbleOf,
    repeatedChecklistIds,
    turnsOf,
} from "../../../../models/conversations/transcript/transcript";
import { noticeFailure } from "../../../../models/conversations/transcript/sandboxNotice";
import { type ChatIncidents, incidentsOf } from "../../../../models/conversations/transcript/chatIncidents";
import { type NoticeLayout, noticeLayoutOf } from "../../../../models/conversations/transcript/noticeLayout";
import { isTimeSpent } from "../../../../models/conversations/transcript/turnTimeSplit";

// The transcript as one pane draws it: turns, the live bubble, each turn's pictures and documents, fork cuts, day marks,
// the skeleton.

// What the pane reads of its conversation to draw it.
export interface PaneTranscriptHost {
    readonly messages: Readonly<Ref<readonly ChatMessage[]>>;
    // The row the live run last wrote words into (TranscriptClock.writing).
    readonly writing: Readonly<Ref<number | undefined>>;
    readonly streaming: Readonly<Ref<boolean>>;
    // A person ended the live turn (ConversationView.ending): nothing is being written any more, whatever still unwinds.
    readonly ending: Readonly<Ref<string | undefined>>;
    readonly awaitingDecision: Readonly<Ref<boolean>>;
    // Runs drawn unfolded, which already show every picture their cards hold.
    readonly showToolCalls: Readonly<Ref<boolean>>;
    // This conversation's transcript read, in flight with nothing painted; keyed by the conversation, so a tab switch
    // drops its skeleton at once.
    readonly loading: Ref<boolean>;
    readonly conversationId: Ref<string>;
    // The agents list saying this chat is mid-turn or parked on a person: it owes rows even while none has arrived.
    readonly rowsOwed: Readonly<Ref<boolean>>;
    // How the last read of this chat went, when it has not answered (TranscriptView.refresh).
    readonly refresh: Readonly<Ref<TranscriptRefresh | undefined>>;
    // The files streaming into the live turn's calls right now (TurnClient.fileDrafts).
    readonly fileDrafts: Readonly<Ref<ReadonlyMap<string, WritingDraft>>>;
    // Whether a notice's wait still runs (noticeWait.ts): such a row stays in the column, off its turn's receipt.
    readonly pending: (row: ChatMessage) => boolean;
}

// Where each notice is drawn (noticeLayout.ts): a card for what arrived, a strip for the failure a turn ended on, a line
// for a wait still running, and the rest on each turn's receipt, reused frame to frame as the incidents are. The turn
// still being written ends on nothing yet, and its receipt shows its count alone.
const useNotices = (
    turns: Readonly<Ref<readonly ChatTurn[]>>,
    incidents: Readonly<Ref<ChatIncidents>>,
    streaming: Readonly<Ref<boolean>>,
    pending: (row: ChatMessage) => boolean,
) => {
    const liveTurn = computed(() => (streaming.value ? turns.value.at(-1)?.id : undefined));
    const notices = computed<NoticeLayout>((previous) =>
        noticeLayoutOf(turns.value, { incidentFolded: incidents.value.folded, liveTurn: liveTurn.value, pending }, previous),
    );
    // The run being written, which a message sent into it draws as two turns or more: none of them is done before it is.
    const liveRun = computed(() => (streaming.value ? turns.value.at(-1)?.messages[0]?.run : undefined));
    const runsNow = (turn: ChatTurn): boolean => turn.id === liveTurn.value || (liveRun.value !== undefined && turn.messages[0]?.run === liveRun.value);
    return { notices, runsNow };
};

// The markdown files a finished turn wrote, for the row that says which of them are notes (ChatTurnNotes). Not while it
// writes: a note says how things came out, and there is nothing to take back until it lands.
const finishedMarkdownOf = (turn: ChatTurn, writing: ChatTurn[`id`] | undefined): readonly string[] | undefined => {
    const written = turn.id === writing ? [] : markdownWritesOf(turn);
    return written.length === 0 ? undefined : written;
};

// What the live turn is writing: which of its files this moment, and its list with the ones still streaming in, each
// handed back as the same object while it says the same thing, since a draft moves with every word written.
const useLiveFiles = (
    writingTurn: Readonly<Ref<ChatTurn | undefined>>,
    deliverables: Readonly<Ref<ReadonlyMap<number, readonly ChatDeliverable[]>>>,
    drafts: PaneTranscriptHost["fileDrafts"],
) => {
    const files = computed<readonly ChatDeliverable[]>((previous) => {
        const turn = writingTurn.value;
        return turn === undefined ? [] : withFilesStreaming(deliverables.value.get(turn.id) ?? [], drafts.value.values(), turn.id, previous);
    });
    const writing = computed<ReadonlySet<string> | undefined>((previous) =>
        writingTurn.value === undefined ? undefined : pathsBeingWritten(writingTurn.value, drafts.value.values(), previous),
    );
    return { files, writing };
};

export const usePaneTranscript = (pane: PaneTranscriptHost) => {
    const { messages, ending, awaitingDecision } = pane;
    // Whether the live turn is still writing, read off its rows as well as its stream: a failure that ended the turn is
    // the last word, however long the stream takes to close behind it, so nothing draws the turn as working under it
    // (2026-10-20: "Thinking…" stood under a usage-limit notice for two seconds, fixed in one runtime's loop only). A row
    // drawn after the failure (a renewal's run going on) makes it working again; where the turn's time went, said after
    // everything else at its end, is not one.
    const endedOnFailure = computed(() => {
        const last = messages.value.findLast((row) => !isTimeSpent(row));
        return last?.role === `notice` && noticeFailure(last)?.ends === true;
    });
    const streaming = computed(() => pane.streaming.value && !endedOnFailure.value);
    // The bubble this turn writes into, if any (liveBubbleOf); recomputed per frame, scanning only the tail.
    const liveBubble = computed(() => liveBubbleOf(messages.value, pane.writing.value));
    // The status line belongs at the transcript's very end: inside the live bubble only while that bubble is the last row.
    // Rows drawn after it (a notice of a switched account, a rebase, a resumed turn) push it to the column's foot.
    const statusBelow = computed(() => liveBubble.value !== undefined && liveBubble.value !== messages.value.at(-1));
    // Settled turns come back as the same objects frame to frame (turnsOf's `previous`), so a streamed reply redraws its own
    // turn, not every turn above it.
    const turns = computed<ChatTurn[]>((previous) => turnsOf(messages.value, previous));
    // A turn whose pictures didn't change keeps its array (shotsByTurn), so a settled strip isn't redrawn per paint.
    const attached = computed<ReadonlySet<string>>((previous) => attachedPathsOf(turns.value, previous));
    const turnShots = computed<ReadonlyMap<number, readonly ChatShot[]>>((previous) => shotsByTurn(turns.value, attached.value, previous));
    // What a strip draws while the cards are unfolded, which draw every picture a call showed: the ones no call did.
    const leftShots = computed(() => new Map([...turnShots.value].map(([turnId, shots]) => [turnId, shots.filter((shot) => shot.left === true)])));
    // Same reuse for each turn's documents (deliverablesByTurn).
    const turnDeliverables = computed<ReadonlyMap<number, readonly ChatDeliverable[]>>((previous) => deliverablesByTurn(turns.value, previous));
    // The turn still being written, if any; a card it parked on is the reader's move, so its documents read as settled.
    const writingTurn = computed(() => (streaming.value && ending.value === undefined && !awaitingDecision.value ? turns.value.at(-1) : undefined));
    const live = useLiveFiles(writingTurn, turnDeliverables, pane.fileDrafts);
    const repeatedChecklists = computed(() => repeatedChecklistIds(messages.value));
    // One row per refusal however often it was tried (chatIncidents.ts): the rows it folds are not drawn, and the row
    // drawn for it carries every attempt.
    const incidents = computed<ChatIncidents>((previous) => incidentsOf(messages.value, previous));
    const { notices, runsNow } = useNotices(turns, incidents, streaming, pane.pending);
    // Loading as the pane draws it: a read in flight over nothing painted, or rows the agents list says this chat owes that
    // no failed read has given up on (a read that failed says so, with a press to ask again). Never the invitation to
    // start a conversation: running chats opened on that after a phone woke, until the app was relaunched.
    const waiting = computed(
        () =>
            pane.loading.value ||
            (pane.rowsOwed.value && messages.value.length === 0 && !streaming.value && pane.refresh.value?.kind !== `failed`),
    );

    return {
        turns,
        turnShots,
        repeatedChecklists,
        incidents,
        notices,
        // Whether the turn's run is still going, for its receipt to say no ending yet.
        runsNow,
        // The bubble currently being streamed into, by id.
        liveRow: computed(() => (streaming.value ? liveBubble.value?.id : undefined)),
        // True for the assistant bubble currently being streamed into.
        isStreaming: (message: ChatMessage): boolean => streaming.value && liveBubble.value?.id === message.id,
        // Rows follow the live bubble, so its status line is drawn at the column's foot instead (statusBelow).
        statusBelow,
        // A sent turn before its first frame, or one whose bubble has rows under it, drawn at the column's foot; a parked
        // card is the prompt, not idle work, unless a person ended the turn, which the line then says.
        showTurnStatus: computed(
            () =>
                streaming.value &&
                (!awaitingDecision.value || ending.value !== undefined) &&
                (liveBubble.value === undefined || statusBelow.value),
        ),
        // A turn's strip, of what its cards do not draw while runs are unfolded, from its first picture: a turn still
        // writing shows what it has looked at so far, which is what a reader steers it by, the way its documents show from
        // the first write (deliverablesOf).
        stripOf: (turn: ChatTurn): readonly ChatShot[] | undefined => {
            const shots = (pane.showToolCalls.value ? leftShots : turnShots).value.get(turn.id);
            return shots === undefined || shots.length === 0 ? undefined : shots;
        },
        // A turn's documents, from the first one it writes: a document still being written opens in the conversation's
        // copy and follows each write as it lands (FileViewer's live refresh), which is how a reader watches an agent
        // write it. Drawn folded or unfolded, since a card names a file where it was written and this is the turn's
        // whole list.
        deliverablesOf: (turn: ChatTurn): readonly ChatDeliverable[] | undefined => {
            const deliverables = turn.id === writingTurn.value?.id ? live.files.value : turnDeliverables.value.get(turn.id);
            return deliverables === undefined || deliverables.length === 0 ? undefined : deliverables;
        },
        markdownOf: (turn: ChatTurn): readonly string[] | undefined => finishedMarkdownOf(turn, writingTurn.value?.id),
        // The files a turn still at work is writing this moment, none or more; undefined for one that has finished, whose
        // files are all there is going to be.
        writingIn: (turn: ChatTurn): ReadonlySet<string> | undefined => (turn.id === writingTurn.value?.id ? live.writing.value : undefined),
        // How each surviving checklist snapshot draws: the list once per turn, then only what moved.
        checklistViews: computed<Map<number, ChecklistView>>((previous) => checklistViewsOf(turns.value, repeatedChecklists.value, previous)),
        // The date named above the first turn sent on a given day, so each prompt's own stamp shrinks to the clock.
        dayMarks: computed(() => dayMarksOf(turns.value)),
        // What a fork below each turn inherits, built as one index since `turns` rebuilds every streaming paint.
        forkCuts: computed(() => forkCutsOf(turns.value)),
        // The boundaries that index doesn't cover, keyed by the message each sits above: folded messages, the first.
        cutsAbove: computed(() => cutsAboveOf(turns.value)),
        // Gated, so a warm daemon's fast answer paints no placeholder; without one a load reads as data loss.
        skeleton: useLoadingReveal(waiting, pane.conversationId),
        // Whether anything is still on its way, the empty chat's words held back meanwhile.
        waiting,
        // What is said beside a painted chat about a read that has not answered: the saved copy is what shows. A live
        // stream is fresher than either, so it says nothing then.
        staleness: computed(() => (messages.value.length === 0 || streaming.value ? undefined : pane.refresh.value)),
    };
};
