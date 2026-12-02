import type { AskQuestion, ChildMove } from "@intentic/sandbox-contract/events/requests";
import { questionWords as childQuestionWords } from "@intentic/sandbox-contract/events/child-news";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { taskLine } from "./child-spec.js";
import type { ChildActionResult, ChildSpawnSpec } from "./children.js";

// Every sentence a parent is told about its children, in one place: why a start or a message did not go, what a card
// asks, where a moved or stopped child went. children.ts decides; these say it.

// How long one wait behind another turn may last; past it the parent is told its words were not delivered.
export const BEHIND_MAX_MS = 2 * 60 * 60_000;

// Why a child's turn never started, as the ending its parent reads.
export const NOT_STARTED = {
    stuck: `The turn already running on it did not end within ${BEHIND_MAX_MS / 3_600_000} hours, so your message was not delivered: send it again once it is free.`,
    busy: "Other turns kept its conversation busy, so your message was not delivered: send it again once it is free.",
    archived: "That child is archived: only a person's message reopens it.",
    cancelled: "Cancelled by its parent before it started.",
} as const satisfies Record<string, string>;

// What a cancelled child's ending says, whatever its turn was doing when the cancel came.
export const CANCELLED = "Stopped: its parent cancelled it.";

// What a parent is told of the question its child parked on (child-news.ts composes it, so the parent's chat reads it back).
export const questionWords = (childId: string, spec: ChildSpawnSpec, questions: readonly AskQuestion[]): string =>
    childQuestionWords({ child: childId, title: taskLine(spec) }, questions);

// A paused child's re-run is no longer coming: the sandbox gave it up or dropped it, or a person ran the turn themselves.
export const noRerun = (ranElsewhere: boolean): string =>
    ranElsewhere
        ? "Its turn was run again from its own chat rather than for you: read its chat for how that went, or send it again."
        : "The sandbox did not run it again after all (the re-run was given up or dropped), so it is not coming back by itself: send it again, or give the task to another agent.";

// What a child moved by its fallbacks is told as its turn there opens: why it moved, and to carry on.
export const carryOnWords = (from: ChildSpawnSpec, to: ChildSpawnSpec, failure: string): string =>
    `Your last turn on ${from.provider}/${from.model} was refused ("${failure.replaceAll(/\s+/gu, " ").trim().slice(0, 300)}"), so you now run on ` +
    `${to.provider}/${to.model}, in the same worktree with your work so far. Carry on with your task from where you stopped, and end with your report as before.`;

// Why the sandbox sent a child's turn again by itself, in its parent's words.
const RERUN_WHY = {
    auth: "its Claude sign-in was renewed",
    outage: "its model provider came back",
    restart: "the sandbox restarted in the middle of its turn",
    stopped: "its last turn stopped short",
    memory: "the sandbox ran out of memory and killed its last turn, and memory has since stayed free",
    limit: "its allowance reopened",
    switched: "its allowance ran out and it moved to another account",
    carried: "its allowance ran out and it moved to another account",
    trimmed: "its allowance ran out and it went on in a trimmed copy of its session",
    summarized: "its allowance ran out and it went on in a fresh session opened with a summary",
    refused: "its allowance refused the last attempt before anything ran",
    door: "its last attempt was turned away before anything ran",
    overflow: "its session outgrew the model's window",
    flagged: "its model's safety classifier stopped the last attempt and a person chose to go on",
    continued: "a person chose to carry on after its last turn stopped",
    answered: "the sandbox restarted while it waited on an answer",
} as const satisfies Record<ResumeReason, string>;

// What started a turn on a child without its parent, in words for the parent.
export const startedWhy = (started: DomainEventMap["run.started"]): string => {
    if (started.resume !== undefined) {
        return `the sandbox sent its turn again by itself because ${RERUN_WHY[started.resume]}`;
    }
    const speaker = started.speaker;
    if (speaker?.kind === "agent") {
        return `another conversation, \`${speaker.conversationId}\`, sent it a message`;
    }
    return speaker?.kind === "sandbox" && speaker.source !== undefined
        ? `the sandbox started a turn on it (${speaker.source})`
        : "the sandbox started a turn on it";
};

// Which supervisor move is held, so the card names the action truthfully rather than a generic one. The owner reads a
// spawned child as the editor names every agent another one started, whichever mechanism started it.
export const MOVE_TITLE = {
    spawn: "Start a subagent",
    send: "Send this to a subagent",
    answer: "Answer a subagent",
} as const satisfies Readonly<Record<ChildMove, string>>;
export const MOVE_BUTTON = { spawn: "Start it", send: "Send it", answer: "Answer it" } as const satisfies Readonly<Record<ChildMove, string>>;

// The card's second allow: this move, and every held one on the same provider for the rest of the parent's turn.
export const ALWAYS_LABEL = "Allow for the rest of this turn";

// What the card quotes of the parent's words to a child: enough to judge it by, not a second transcript.
const MESSAGE_SHOWN = 600;

// The parent's words as the card quotes them: cut at MESSAGE_SHOWN, back to the last word that fits whole where one ends
// near the cut, and marked, so a quote never stops mid-word as though that were all it said.
export const quoted = (words: string): string => {
    const trimmed = words.trim();
    if (trimmed.length <= MESSAGE_SHOWN) {
        return trimmed;
    }
    const cut = trimmed.slice(0, MESSAGE_SHOWN);
    const lastSpace = cut.search(/\s\S*$/u);
    return `${(lastSpace > MESSAGE_SHOWN - 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
};

// The most section names a card lists of the parent's words: a table of contents, not a second quote.
const HEADINGS_SHOWN = 8;

// The section names of the parent's words, in order, read off the whole text rather than the quote, so what the cut left
// out still shows by name. Only for words that are a document of sections (two at least), and never a `#` line inside a
// fenced block, which is code.
export const headingsOf = (words: string): string[] | undefined => {
    const headings: string[] = [];
    let fenced = false;
    for (const line of words.split("\n")) {
        if (/^\s*(```|~~~)/u.test(line)) {
            fenced = !fenced;
            continue;
        }
        const heading = fenced ? null : /^#{1,3}\s+(.+?)\s*#*\s*$/u.exec(line);
        if (heading?.[1] !== undefined) {
            headings.push(heading[1]);
        }
    }
    return headings.length < 2 ? undefined : headings.slice(0, HEADINGS_SHOWN);
};

// Why a hold refuses with nowhere to ask: a detached `agents` shell, or a turn that already ended.
export const nowhereToAsk = (reason: string): string =>
    `Held for the owner: ${reason}. This call arrived outside a live turn, so there was nowhere to ask them. Ask in chat; their guardrails decide this per provider (\`agents.spawnAfterOutside\`).`;

// What a move that went unanswered tells its parent: why the owner was asked, and that it may ask again, which raises a
// new card; nothing about it was declined. A card lives exactly as long as the parent's turn: no clock ends it
// (docs/architecture/conventions.md, "A person's answers"). 2026-10-12: it also ended after six hours; dropped, since
// the turn that holds it is the one bound that means anything to the owner.
export const unansweredWords = (move: ChildMove, reason: string): string =>
    `Nobody answered the owner's card to ${move === "spawn" ? "start" : move} this subagent before your turn ended, so it did not run. It was held because ${reason}. Nothing was declined: you may ask again, which raises a new card, and waiting on it keeps your turn (and so the card) open. If the work cannot wait for the owner, say what you left undone.`;

// What a parent is told of a move held for the owner: why it was held, and how long the card waits. Nothing holds its
// call open while they decide: it carries on, and hears what becomes of the move.
const heldFor = (reason: string): string =>
    `Held for the owner's approval, because ${reason}. A card in your chat asks them, and you carry on meanwhile. The card lasts while your turn does: if nobody answers by then the move does not happen, nothing is declined, and you may ask again.`;
// Its last sentence is for a turn nobody watches: on 2026-11-24 a subagent waited hours on a card raised in the night,
// until its own parent told it to do that part itself.
export const heldStart = (reason: string): string =>
    `${heldFor(reason)} It starts once they allow it; wait on it like any child, which also keeps your turn, and the card, open. If they decline, or your turn ends first, it ends as failed without having run. If nobody may be there to answer for a while and you can do its part yourself, do that instead of waiting on the card.`;
export const heldMessage = (reason: string): string => `${heldFor(reason)} It goes to the child once they allow it, and you are told if it does not.`;
export const heldAnswer = (reason: string): string => `${heldFor(reason)} Your answer goes once they allow it, and you are told if it does not.`;
// What a held start's roster row says while the owner decides.
export const START_SUMMARY = "Waiting for the owner to allow its start, on the card in your chat.";

export const laneHeldNote = (id: string, reason: string): string =>
    `Held before it starts: ${reason}. It starts by itself, or comes back unstarted (having spent nothing) if the records call its model spent by then; supervise it with wait(target: "${id}").`;

export const movedWords = (from: ChildSpawnSpec, to: ChildSpawnSpec): string =>
    `Moved from ${from.provider}/${from.model} to ${to.provider}/${to.model}: its next turn runs there in the same worktree, in a fresh session seeded from its own record.`;

// What a cancel found to stop, as its parent reads it. A cancelled conversation stays stopped (conversations/actor/conversation-halt.ts): nothing
// the sandbox does wakes it again, only a message.
export const CANCEL_NOTES = {
    running:
        "Cancelled: its turn is being stopped, and it ends as killed. It stays stopped: nothing it left running wakes it again. Whatever it already wrote stays on its own branch: send it a message to carry on (naming a provider and model moves it there), or merge it to bring that work into your checkout.",
    waiting: "Cancelled: it will not start. Send it a message if you want it after all.",
    paused: "Cancelled: the sandbox will not run it again by itself, and it ends as killed. Send it a message to carry on from where it stopped.",
    idle: "Cancelled: its own turn had already ended.",
} as const satisfies Record<string, string>;

// A cancel that found nothing at all to stop or take away.
export const NOTHING_TO_CANCEL = "It is not running, and nothing is booked to run it again: there is nothing to cancel.";

// What a cancel took away that would have woken the conversation it named by itself.
interface QuietedWords {
    readonly jobs: number;
    readonly watches: number;
    readonly rerun: boolean;
    readonly promise?: boolean;
}

const tookWords = (quieted: QuietedWords): string[] => [
    ...(quieted.jobs > 0 ? [`stopped ${quieted.jobs} background job${quieted.jobs === 1 ? "" : "s"} it left running`] : []),
    ...(quieted.watches > 0 ? [`disarmed ${quieted.watches} watch${quieted.watches === 1 ? "" : "es"} that would have woken it`] : []),
    ...(quieted.rerun ? ["dropped the re-run the sandbox had booked for it"] : []),
    ...(quieted.promise === true ? ['cleared the "resuming" its card still showed with nothing booked to resume it, so it now reads as stopped'] : []),
];

// What else a cancel reached: the subagents below the one it named, and what would have woken that one by itself.
export const cancelledWords = (below: number, quieted: QuietedWords | undefined): string => {
    const took = quieted === undefined ? [] : tookWords(quieted);
    return [
        ...(took.length === 0 ? [] : [`It also ${took.join(", ")}.`]),
        ...(below === 0 ? [] : [`${below} subagent${below === 1 ? "" : "s"} below it (ones it started, and theirs) ${below === 1 ? "was" : "were"} cancelled with it, and stay stopped until a message reaches them.`]),
    ].join(" ");
};

// A send naming only part of a move (a provider with no model, an effort with no provider): sent unmoved, its parent read
// the plain "Sent" as the move having happened.
export const HALF_A_MOVE: ChildActionResult = {
    ok: false,
    message: "Nothing was sent: to move it, name both a provider and a model (a loop or an effort only beside them), or neither to send it where it is.",
};

// A linked task runs on the other sandbox's own providers, which this one does not choose.
export const LINKED_REHOME: ChildActionResult = {
    ok: false,
    message: "That task runs in another sandbox, on that sandbox's providers: it cannot be moved from here. Send it without a provider and model.",
};

// A merge has nothing to bring in from a linked task: its work never comes into this checkout.
export const LINKED_MERGE: ChildActionResult = {
    ok: false,
    message: "That task ran in another sandbox and lands there: there is nothing of it to merge into this checkout.",
};
