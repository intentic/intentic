import { agentWordsBody } from "@intentic/sandbox-contract/events/agent-words";
import { opensTopic, topicStart } from "@intentic/sandbox-contract/events/topic";
import { settledRequests } from "@intentic/sandbox-contract/policy/request-status";
import { editorContextPointer, holdsRequest, isAwaitingDecision, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { EditorContext } from "@intentic/sandbox-contract/schemas/agent";
import type { TodoItem } from "@intentic/sandbox-contract/events/requests";
import { formatDate } from "@intentic/ui/format";
import { errandOf } from "../run/errands";

// Transcript vocabulary, independent of how it's produced. A row is the contract's TranscriptRow, folded from a turn's
// frames by the daemon (transcript-fold.ts); this file adds only an id and the mark for a row this window wrote itself.
// Plain value types and pure functions only, no ref, network, or daemon access.

export interface ChatMessage extends TranscriptRow {
    // Stable for the message's life in this window: what a view keys on, and what an answer names.
    readonly id: number;
    // True for a row this window drew, not the daemon's record; recordedRows excludes it, replay never restores it.
    readonly local?: true;
    // A row this window drew for a pick in the composer that moves the conversation (another account, provider or loop):
    // it ends the refusals above it as the sandbox's own move does, so they fold into it (chatIncidents.ts).
    readonly switched?: true;
    // Where this row sits in the daemon's record, for a row read from it: the last such row is where this window's next
    // read of the record carries on from (recordCursor), and the first is where paging back starts. Absent on a live
    // run's rows until the record holds them, and on rows this window drew.
    readonly at?: number;
    // Says what THIS window's next send will do, not what happened: the "switched" divider while its pick is unsent
    // (ComposerSelection). Every other window, and this one after a reload, has a next send of its own, so the row is
    // never mirrored (transcriptCache.ts persistable); the send that makes it true takes the mark off, and it is history.
    readonly upcoming?: true;
}

/* Older retries recorded the restored checklist even when the provider refused before doing any work. */
export const repeatedChecklistIds = (messages: readonly ChatMessage[]): Set<number> => {
    const hidden = new Set<number>();
    let previous: TranscriptRow["todos"];
    for (const message of messages) {
        if (message.role === `notice`) {
            continue;
        }
        const items = message.role === `assistant` ? message.todos : undefined;
        if (
            items !== undefined &&
            items.length > 0 &&
            previous?.length === items.length &&
            message.text.length === 0 &&
            !message.thinking &&
            !message.tools?.length &&
            !message.attachments?.length &&
            message.usage === undefined &&
            !holdsRequest(message) &&
            items.every((item, index) => {
                const before = previous![index]!;
                return item.content === before.content && item.status === before.status && item.activeForm === before.activeForm;
            })
        ) {
            hidden.add(message.id);
        }
        previous = items;
    }
    return hidden;
};

/* What one checklist snapshot draws. A list is state, not an event: repeating all of it per status flip costs N² lines
   in an N-task turn, so only the turn's first snapshot draws the list and the rest draw what moved since. */
export type ChecklistView = { readonly kind: "full" } | ChecklistDelta;

export interface ChecklistDelta {
    readonly kind: "delta";
    // Items carried whole, not as text: the label depends on whether the bubble is live, which only the view knows.
    readonly finished: readonly TodoItem[];
    readonly started: readonly TodoItem[];
    // Tasks the baton moved on from without completing, which a finished/started pair alone reads as a completion.
    readonly parked: readonly TodoItem[];
    readonly added: number;
    readonly dropped: number;
    // Completed count BEFORE this snapshot: the row states an advance, so its figure can't be read as the list's state now.
    readonly doneBefore: number;
    readonly done: number;
    readonly total: number;
}

const FULL: ChecklistView = { kind: `full` };

// Shared by the deltas that park nothing, so the renderer gets the same array each rebuild, not a fresh equal one.
const NOTHING_PARKED: readonly TodoItem[] = [];

// A snapshot that moved nothing (a TaskList resync restating what is already drawn) has no line to draw at all.
export const changedNothing = (view: ChecklistView): boolean =>
    view.kind === `delta` && view.finished.length === 0 && view.started.length === 0 && view.added === 0 && view.dropped === 0;

// Matched by subject, the only stable field a TodoItem carries; a re-subjected task reads as one dropped and one added.
const deltaOf = (before: readonly TodoItem[], after: readonly TodoItem[]): ChecklistDelta => {
    const was = new Map(before.map((item) => [item.content, item.status]));
    const finished: TodoItem[] = [];
    const started: TodoItem[] = [];
    let added = 0;
    let done = 0;
    for (const item of after) {
        const previous = was.get(item.content);
        was.delete(item.content);
        if (item.status === `completed`) {
            done += 1;
        }
        if (previous === undefined) {
            added += 1;
        }
        if (previous === item.status) {
            continue;
        }
        if (item.status === `completed`) {
            finished.push(item);
        } else if (item.status === `in_progress`) {
            started.push(item);
        }
    }
    // Only where the baton moved: a task that stays active across a snapshot is not news, one left behind by a new
    // start is — it is why the count can hold still while the active row moves on.
    const now = new Map(after.map((item) => [item.content, item]));
    const parked =
        started.length === 0
            ? NOTHING_PARKED
            : before
                  .filter((item) => item.status === `in_progress`)
                  .map((item) => now.get(item.content))
                  .filter((item): item is TodoItem => item !== undefined && item.status !== `completed`);
    const doneBefore = before.filter((item) => item.status === `completed`).length;
    return { kind: `delta`, finished, started, parked, added, dropped: was.size, doneBefore, done, total: after.length };
};

// Keyed by message id; a message absent from the map draws its list in full, so an unmapped snapshot degrades to the
// unabridged rendering rather than to nothing. `repeated` messages are skipped because they are never drawn.
// A checklist delta is a fresh object on every rebuild, and rows memoise on their view: `drawn` hands back the last
// map, whose equal views are kept so only a row whose checklist actually moved redraws on a streamed frame.
const sameView = (a: ChecklistView, b: ChecklistView): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

// One turn's views, read in order: the turn's first list in full, then what each later one moved, and its last list that
// moved anything in full again.
const viewsOfTurn = (lists: readonly ChatMessage[], hidden: readonly boolean[], drawn: ReadonlyMap<number, ChecklistView> | undefined): [number, ChecklistView][] => {
    const views: [number, ChecklistView][] = [];
    // Reset per turn, not per conversation: a new prompt re-states the whole list once to orient the reader.
    let previous: readonly TodoItem[] | undefined;
    let latest: number | undefined;
    for (const [index, message] of lists.entries()) {
        if (hidden[index] === true) {
            continue;
        }
        const items = message.todos!;
        const view = previous === undefined ? FULL : deltaOf(previous, items);
        views.push([message.id, view]);
        previous = items;
        if (!changedNothing(view)) {
            latest = message.id;
        }
    }
    // Read top-down, the opening list is the most prominent thing in the turn and the least true by the end of it,
    // with every move after it worth a line. So the turn ENDS on the list too: the last snapshot that moved
    // anything draws in full, which is the one still standing when the reader gets there.
    return views.map(([id, view]): [number, ChecklistView] => {
        const shown = id === latest ? FULL : view;
        // Swapped for last frame's where the two are equal, so a row keyed on its view keeps its memo.
        const was = drawn?.get(id);
        return [id, was !== undefined && sameView(was, shown) ? was : shown];
    });
};

// A turn's views as last read, by the turn object (turnsOf hands an unchanged turn back as the same object) and which of
// its lists were repeats: a streamed frame reads the turn it changed, and compares no settled turn's views again.
const viewsByTurn = new WeakMap<
    ChatTurn,
    { readonly lists: readonly ChatMessage[]; readonly hidden: readonly boolean[]; readonly views: readonly [number, ChecklistView][] }
>();

export const checklistViewsOf = (
    turns: readonly ChatTurn[],
    repeated: ReadonlySet<number>,
    drawn?: ReadonlyMap<number, ChecklistView>,
): Map<number, ChecklistView> => {
    const views = new Map<number, ChecklistView>();
    for (const turn of turns) {
        const held = viewsByTurn.get(turn);
        const lists = held?.lists ?? turn.messages.filter((message) => message.role === `assistant` && (message.todos?.length ?? 0) > 0);
        const hidden = lists.map((message) => repeated.has(message.id));
        const reuse = held !== undefined && held.hidden.every((was, index) => was === hidden[index]);
        const entries = reuse ? held.views : viewsOfTurn(lists, hidden, drawn);
        if (!reuse) {
            viewsByTurn.set(turn, { lists, hidden, views: entries });
        }
        for (const [id, view] of entries) {
            views.set(id, view);
        }
    }
    return views;
};

/* A file the user attached to a turn, already uploaded to the workspace before send, as the COMPOSER holds it. */
export interface ChatAttachment {
    readonly name: string;
    // Workspace-relative upload path (.intentic/records/artifacts/attachments/<uuid>/<name>).
    readonly path: string;
}

// The user's bubble a send draws before the daemon's row arrives, saying what that row will: the words, the files, and
// the file (and lines) the person was looking at, never the selected text itself.
export const sentBubble = (text: string, attachments: readonly ChatAttachment[], editorContext?: EditorContext): Omit<ChatMessage, "id"> => {
    const row: Omit<ChatMessage, "id"> = { role: `user`, text };
    if (attachments.length > 0) {
        row.attachments = attachments.map((file) => file.path);
    }
    if (editorContext !== undefined) {
        row.editorContext = editorContextPointer(editorContext);
    }
    return row;
};

// Freezes the card a stopped bubble is parked on as `cancelled`, a gate's with the rest (a Stop withdraws the asks its turn
// raised), since the aborted stream will never answer it. Returns the same message when it holds none, so a Stop only
// re-renders bubbles that actually changed.
export const withCancelledCards = (message: ChatMessage): ChatMessage =>
    isAwaitingDecision(message) ? { ...message, ...settledRequests(message, undefined) } : message;

// One exchange: a user prompt and everything produced in reply, up to the next prompt. Grouped so the prompt can pin to
// the scroller's top while its answer scrolls beneath; identified by its opening message's id.
export interface ChatTurn {
    readonly id: number;
    readonly messages: ChatMessage[];
    // Every user message the turn folded in (nudge or errand), rendered as the opener's "↳ …×N" trailer.
    readonly folded: readonly ChatMessage[];
}

// A call allowed on a card that names it (PermissionAsk.call), whose own step stands in the same row: the step is the
// record of it, so the card goes and the row reads as any other run of steps. An agent on this computer asks about every
// call it makes, and each yes used to stay in the chat as a card of its own, a screen of "Allowed" between two sentences.
// A refusal keeps its card: what did not happen has no step to say so.
export const allowedAsStep = (message: ChatMessage): boolean => {
    const { permission } = message;
    return (
        permission?.call !== undefined &&
        (permission.status === `allowed` || permission.status === `always` || permission.status === `everything`) &&
        (message.tools ?? []).some((tool) => tool.id === permission.call)
    );
};

/** Whether a reply's row holds any work of its own, a card it carries aside. */
export const saysAnything = (row: Pick<ChatMessage, "text" | "thinking" | "tools" | "todos">): boolean =>
    row.text.length > 0 || (row.thinking?.length ?? 0) > 0 || (row.tools?.length ?? 0) > 0 || (row.todos?.length ?? 0) > 0;

// Count of rows the daemon's record holds for these bubbles, the prefix count a fork copies. Excludes `local` rows and
// an opened-but-unwritten bubble, which the daemon drops rather than records.
export const recordedRows = (messages: readonly ChatMessage[]): number =>
    messages.filter((message) => message.local !== true && (message.role !== `assistant` || saysAnything(message) || holdsRequest(message))).length;

// Names the refusal after a denied tool; plain "Continue" would read as re-running the declined command.
export const CONTINUATIONS = {
    plain: `Continue`,
    afterDenial: `Continue, without the step I declined.`,
} as const;

// Which of the app's own continuations a prompt is, word for word. It goes out in English, since that is what the
// agent reads and what stored transcripts hold, so the transcript names it to put it in the reader's language.
export const continuationKind = (text: string): keyof typeof CONTINUATIONS | undefined =>
    text === CONTINUATIONS.plain ? `plain` : text === CONTINUATIONS.afterDenial ? `afterDenial` : undefined;

// Normalizes to lower case, single-spaced, with trailing "."/"!"/"…" stripped; a trailing "?" is kept, since
// "continue?" asks rather than consents.
const bareText = (text: string): string =>
    text
        .trim()
        .toLowerCase()
        .replace(/[.!…]+$/u, ``)
        .trim()
        .replace(/\s+/gu, ` `);

// Matched against the whole message, so "continue, but skip the tests" still pins as a real instruction.
const ACKNOWLEDGMENTS = new Set([
    ...Object.values(CONTINUATIONS).map(bareText),
    `continue`,
    `please continue`,
    `keep going`,
    `go`,
    `go on`,
    `go ahead`,
    `go for it`,
    `carry on`,
    `proceed`,
    `resume`,
    `next`,
    `do it`,
    `do that`,
    `yes`,
    `yes please`,
    `y`,
    `yep`,
    `yeah`,
    `ok`,
    `okay`,
    `k`,
    `sure`,
    `sounds good`,
    `lgtm`,
    `ship it`,
    `approved`,
    `+1`,
    `👍`,
]);

// Text-only check, separate from the message-level one: the send queue asks this before a message exists, to catch a
// duplicate nudge before delivery (TurnClient.enqueue).
export const isNudgeText = (text: string): boolean => ACKNOWLEDGMENTS.has(bareText(text));

// An attachment makes any text substantive, "continue" plus a screenshot is new material, not a nudge.
export const isAcknowledgment = (message: ChatMessage): boolean => {
    if (message.role !== `user` || (message.attachments?.length ?? 0) > 0) {
        return false;
    }
    return isNudgeText(message.text);
};

// Reads the last PERMISSION card specifically, not the last card of any kind: a dismissed question or rejected plan
// already carries the user's own words about what to do instead. `newest` finds that card; a view asking on every frame
// hands in a reader that reads only the rows changed since its last read (transcriptScan.ts newestOf).
export const newestPermission = (message: ChatMessage): ChatMessage["permission"] => message.permission;
export const continuationFor = (
    messages: readonly ChatMessage[],
    newest: (messages: readonly ChatMessage[]) => ChatMessage["permission"] = (rows) => rows.findLast((message) => message.permission !== undefined)?.permission,
): string => (newest(messages)?.status === `denied` ? CONTINUATIONS.afterDenial : CONTINUATIONS.plain);

// Two different reasons to fold, both pointing at the prompt above: a bare acknowledgment is the user's own contentless
// nudge, an errand is a prompt the app composed on their behalf (errands.ts).
export const foldsIntoTurn = (message: ChatMessage): boolean => isAcknowledgment(message) || errandOf(message) !== undefined;

// What another sandbox sent (sandbox-words.ts): drawn as an arrival, yet asked of the agent as a prompt is, so it opens a
// turn as one. A conversation a contact drives would otherwise be one turn, its days and its forks gone with it.
export const fromSandbox = (message: ChatMessage): boolean => message.agentWords?.sandbox !== undefined;

// Whether a row starts a turn of its own rather than joining the one above it.
const opensTurn = (message: ChatMessage): boolean => fromSandbox(message) || (message.role === `user` && !foldsIntoTurn(message));

// What a message asked of the agent, as a preview quotes it: a person's prompt as typed, another sandbox's words without
// the lines the sandbox wrapped them in; undefined for a row that asked nothing.
export const askedWords = (message: ChatMessage): string | undefined => {
    if (fromSandbox(message)) {
        return agentWordsBody(message.agentWords!.sent)?.said;
    }
    return message.role === `user` ? message.text : undefined;
};

// Everything a chat was asked, in order, as a preview quotes it: the words and the files that came with them.
export const promptsOf = (messages: readonly ChatMessage[]): { readonly text: string; readonly attachments: ChatMessage["attachments"] }[] =>
    messages.flatMap((message) => {
        const text = askedWords(message);
        return text === undefined ? [] : [{ text, attachments: message.attachments }];
    });

// The rows of the last `count` turns: where a phone's first paint of a chat starts (agentTranscript.ts, PHONE_TURNS), so
// the local mirror does not draw 300 rows ahead of a record that will draw a few turns.
export const lastTurns = (messages: readonly ChatMessage[], count: number): readonly ChatMessage[] => {
    let opened = 0;
    for (let index = messages.length - 1; index > 0; index -= 1) {
        const message = messages[index]!;
        if (opensTurn(message)) {
            opened += 1;
            if (opened === count) {
                return messages.slice(index);
            }
        }
    }
    return messages;
};

// The checklist as it stands now: the last snapshot of the LAST turn only. Scoped that way so a finished turn's list
// keeps standing while the reader looks at it, but an unrelated later prompt clears it instead of pinning a stale one.
export const currentChecklist = (messages: readonly ChatMessage[]): readonly TodoItem[] | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        if (opensTurn(message)) {
            return undefined;
        }
        if (message.role === `assistant` && (message.todos?.length ?? 0) > 0) {
            return message.todos;
        }
    }
    return undefined;
};

// Shared by turns that fold nothing, so the renderer gets the same array each rebuild, not a fresh equal one.
const NOTHING_FOLDED: readonly ChatMessage[] = [];

const sameRows = (a: readonly ChatMessage[], b: readonly ChatMessage[]): boolean => a.length === b.length && a.every((message, index) => message === b[index]);

// The messages a turn of these rows folds in, for a turn cut out of another.
const foldedIn = (rows: readonly ChatMessage[]): readonly ChatMessage[] => {
    const folded = rows.filter((message, index) => index > 0 && message.role === `user`);
    return folded.length === 0 ? NOTHING_FOLDED : folded;
};

// How many of `previous`'s turns stand unchanged at the head of `messages`, and the index of the first row after them. A
// turn stands when its rows are the very same objects in the same places and the row after it still opens a turn (or
// there is none), since a turn's grouping is its own rows and where the next prompt cuts it off.
const standingTurns = (messages: readonly ChatMessage[], previous: readonly ChatTurn[]): { readonly count: number; readonly at: number } => {
    let count = 0;
    let at = 0;
    for (const turn of previous) {
        const rows = turn.messages;
        if (at + rows.length > messages.length || !rows.every((message, index) => message === messages[at + index])) {
            break;
        }
        count += 1;
        at += rows.length;
    }
    // The last one matched may have grown: rows were added to it rather than after it.
    if (count > 0 && at < messages.length && !opensTurn(messages[at]!)) {
        count -= 1;
        at -= previous[count]!.messages.length;
    }
    return { count, at };
};

// `previous` is the last grouping of the same transcript. A streamed reply rebuilds this grouping on every frame, and a
// fresh turn object (or a fresh equal `folded`) re-renders the rows of every settled turn keyed on it, so: the turns
// before the first one that changed are handed back as they were, without grouping their rows again (at 4,000 rows,
// regrouping all of them cost 0.9ms a frame), and of the rest, a turn whose rows are the very same objects comes back as
// the very same turn, and a changed turn keeps its old `folded` array when it folds the same messages.
export const turnsOf = (messages: readonly ChatMessage[], previous: readonly ChatTurn[] = []): ChatTurn[] => {
    const standing = standingTurns(messages, previous);
    const turns: { id: number; messages: ChatMessage[]; folded: readonly ChatMessage[] }[] = [];
    for (let index = standing.at; index < messages.length; index += 1) {
        const message = messages[index]!;
        const open = turns.at(-1);
        if (open === undefined || opensTurn(message)) {
            turns.push({ id: message.id, messages: [message], folded: NOTHING_FOLDED });
            continue;
        }
        open.messages.push(message);
        // A new topic opens a turn of its own even where no message of the person's opened it (a subagent's report did):
        // its rows were joining the last turn of the topic before it.
        const topicAt = opensTopic(message) ? topicStart(open.messages, open.messages.length - 1) : 0;
        if (topicAt > 0) {
            const own = open.messages.splice(topicAt);
            open.folded = foldedIn(open.messages);
            turns.push({ id: own[0]!.id, messages: own, folded: foldedIn(own) });
            continue;
        }
        // Assigned only when there is a folded message, so a turn with none keeps the shared empty array.
        if (message.role === `user`) {
            open.folded = open.folded === NOTHING_FOLDED ? [message] : [...open.folded, message];
        }
    }
    const kept = previous.slice(0, standing.count);
    if (previous.length === standing.count) {
        return [...kept, ...turns];
    }
    const before = new Map(previous.slice(standing.count).map((turn) => [turn.id, turn]));
    return [
        ...kept,
        ...turns.map((turn) => {
            const was = before.get(turn.id);
            if (was === undefined) {
                return turn;
            }
            if (sameRows(was.messages, turn.messages)) {
                return was;
            }
            return turn.folded !== NOTHING_FOLDED && sameRows(was.folded, turn.folded) ? { ...turn, folded: was.folded } : turn;
        }),
    ];
};

/** Where a conversation's topics begin, turn by turn, and which turns are of a topic it has left. */
export interface ChatTopics {
    // The row that marks a topic, by the turn it opens. None for the first turn here: nothing stands above it to leave.
    readonly marks: ReadonlyMap<number, ChatMessage>;
    // The turns above the topic it is on, which its agent is told nothing of.
    readonly past: ReadonlySet<number>;
}

const ONE_TOPIC: ChatTopics = { marks: new Map(), past: new Set() };

// `previous` is handed back while it says the same, since this is asked on every frame of a streaming reply.
export const topicsOf = (turns: readonly ChatTurn[], previous: ChatTopics = ONE_TOPIC): ChatTopics => {
    const marks = new Map<number, ChatMessage>();
    let now = 0;
    turns.forEach((turn, index) => {
        const mark = index === 0 ? undefined : turn.messages.find(opensTopic);
        if (mark !== undefined) {
            marks.set(turn.id, mark);
            now = index;
        }
    });
    if (marks.size === 0) {
        return ONE_TOPIC;
    }
    const past = new Set(turns.slice(0, now).map((turn) => turn.id));
    const same =
        previous.marks.size === marks.size &&
        previous.past.size === past.size &&
        [...marks].every(([id, mark]) => previous.marks.get(id) === mark) &&
        [...past].every((id) => previous.past.has(id));
    return same ? previous : { marks, past };
};

// Bubble a live turn is writing into, found by scanning back to the last USER row (or another sandbox's words), not the
// last assistant row anywhere, since a later turn's answer already has one above it. Any other notice is stepped over, not
// stopped at. A message said into the run mid-sentence stands under the sentence, which goes on above it: until the run
// opens a row beneath, the bubble is still the one it was `writing`, told from an earlier turn's by the run both carry.
export const liveBubbleOf = (messages: readonly ChatMessage[], writing?: number): ChatMessage | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const entry = messages[index]!;
        if (entry.role === `user` || fromSandbox(entry)) {
            return writing === undefined || entry.run === undefined
                ? undefined
                : messages.findLast((message) => message.id === writing && message.role === `assistant` && message.run === entry.run);
        }
        if (entry.role === `assistant`) {
            return entry;
        }
    }
    return undefined;
};

// One cut per turn, hung off the turn it closes rather than opens: a reader finishes an answer and thinks "take it from
// here", not "before this prompt". The value is the message count above the line, the rewind's restore index too.
export const forkCutsOf = (turns: readonly ChatTurn[]): Map<number, number> => {
    const cuts = new Map<number, number>();
    let below = 0;
    for (const turn of turns) {
        below += turn.messages.length;
        cuts.set(turn.id, below);
    }
    return cuts;
};

// Fills gaps the turn-level marks (forkCutsOf) miss, keyed by message id, value is its flat-list index above the line.
// - A folded message (nudge/errand): its turn's own close mark already covers a return here.
// - The conversation's first message: nothing sits above it to fork from.
export const cutsAboveOf = (turns: readonly ChatTurn[]): Map<number, number> => {
    const cuts = new Map<number, number>();
    let index = 0;
    for (const turn of turns) {
        for (const message of turn.messages) {
            if (message.role === `user` && message !== turn.messages[0]) {
                cuts.set(message.id, index);
            }
            index += 1;
        }
    }
    return cuts;
};

// The viewer's own calendar day of an instant, as one number: equal exactly when `formatDate` would print the same words.
const calendarDay = (at: number): number => {
    const date = new Date(at);
    return date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate();
};

// When a message was sent: another sandbox's words are drawn as a notice, which keeps its moment as `openedAt`.
const sentOf = (message: ChatMessage): number | undefined => message.sentAt ?? (fromSandbox(message) ? message.openedAt : undefined);

// When a conversation began, where that is not today: read at its top, today's date says nothing. Undefined with no stamp.
export const openedBeforeToday = (messages: readonly ChatMessage[], now: number = Date.now()): number | undefined => {
    const first = messages.find((message) => sentOf(message) !== undefined);
    const at = first === undefined ? undefined : sentOf(first);
    return at === undefined || calendarDay(at) === calendarDay(now) ? undefined : at;
};

// Day a turn was sent on, only where it differs from the last day already shown; taken from the turn's first stamped
// message. Read on every frame of a streaming reply over every turn there is, so days are told apart by number and only
// a day that is shown is put into words.
export const dayMarksOf = (turns: readonly ChatTurn[]): Map<number, string> => {
    const marks = new Map<number, string>();
    let marked: number | undefined;
    for (const turn of turns) {
        const sent = turn.messages.find((message) => sentOf(message) !== undefined);
        const sentAt = sent === undefined ? undefined : sentOf(sent);
        if (sentAt === undefined) {
            continue;
        }
        const day = calendarDay(sentAt);
        if (day !== marked) {
            marks.set(turn.id, formatDate(sentAt));
            marked = day;
        }
    }
    return marks;
};

