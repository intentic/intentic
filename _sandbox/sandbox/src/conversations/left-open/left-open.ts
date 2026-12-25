import { type LeftOpen, leftOpenAsks, leftOpenForYou, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import type { Logger } from "pino";
import type { DomainEventMap } from "../../seams/domain-events.js";
import type { RoleAnswer } from "../../engines/role-answer.js";
import { type PersistedAgent, worktreeOf } from "../registry/agents-store.js";
import { asksChoice, type Happened, leftOpenId, leftOpenLines, leftOpenPart, MAX_ITEMS, metBy, onlyShips, saysNothingLeft } from "./left-open-read.js";

/* WHAT A TURN SAID IT LEFT UNDONE STAYS ON ITS CARD UNTIL SOMEBODY DEALS WITH IT. Agents close a turn with a "Still open"
   or "Not done" part, and a person skimming a long reply files the card as finished with it: the 2026-12-17 audit
   (conversation plate-8zb4) read every closing in this workspace and found 118 items of real work said to be left, never
   picked up again in that conversation, 51 of them still open in the code weeks later. Telling agents to finish was
   tried and taken out (knowledge/decision/no-patch-steering-of-agents.md): the agent's own account of what it left is
   right, and what was missing was anything keeping that account in front of a person.

   So nothing is asked of the agent. As each turn settles, its closing words are read (left-open-read.ts); when they ask
   something or speak of something not done, or earlier items still stand, the `left-open` job sorts them. What is kept is
   of two kinds. `owner` waits on a person, and only that keeps the card out of Finished (agent-standing.ts `blocked`): a
   question (`yesno`, `ask`, written on the item as `asks` so it is answered where it is read), or something only a person
   can do. `work` waits on nobody: what it did not do or offers to do, a mark on a finished card and one press to have it
   done. The rest have a kind so the model has somewhere to put them, and are dropped: what the agent goes on to by itself
   (`plan`), finished work that only has to land or deploy (`ship`), and a check not run or already failing (`check`). An
   item stands on the record (`leftOpen`) until a later turn's closing shows it done, a person answers or sets it aside, or
   what it asked for happens (whatHappened). With no model set for the job the closing's own lines stand, a question as a
   question and the rest unsorted.

   A CLOSING IS OFTEN NOT THE END. Of 375 turns followed by another over four days (to 2026-12-25), 204 were followed by
   one nobody asked for: a subagent reported, a watch fired. Such a closing says how far it got and what comes next, and
   sorted as an ending it offered an orchestrator's owner its own next steps back, "start d19", seven to a list under the
   one question. So the job has a kind for them and is told when the agent goes on, and while its subagents work the card
   and the chat hold back what it offers (agent-summary.ts reportedOpenWork).

   An earlier item is named by its number (`kept`), never written out again: retold by each closing's sort, a question
   ("should the 38 exports nothing here uses be retired from the npm package?") was "decide on 38 exports removal" seven
   turns on, and its id, which a half-typed answer is kept under, changed with every wording.

   Until 2026-12-24 every kept item raised the card: of 93 closings read over two days 82 did, about half of them for work
   nobody had to answer for, and the owner answered nearly all the rest in one breath ("1. Yes. 2. Do it yourself.").

   Shipping was a kept kind (`rollout`) until 2026-12-22, when the owner asked for it gone: this workspace lands, commits
   and deploys everything, so "needs a deploy" is a fact of every turn. An audit of that day's and the day before's 44
   closings found it under the other kinds too ("owner: commit changes"), so the ask names each step of it and onlyShips
   takes out what still slips through. A kind for asides was tried against the same closings and left out: both models
   filed real bugs there ("Still open (not fixed)", four of them). */

// The tail of a closing the job reads: the open part is near its end, and the rest is context.
const CLOSING_CHARS = 6_000;

/** What the job is asked to sort. */
export interface SortAsk {
    readonly closing: string;
    readonly earlier: readonly LeftOpenItem[];
    // Whether the agent runs again by itself after this closing (LeftOpenDeps.goesOn).
    readonly goesOn: boolean;
}

// What the job sorts into, and what each is written down as; one with nothing there is dropped (stillOpen).
const KINDS = {
    yesno: { kind: `owner`, asks: `yes-no` },
    ask: { kind: `owner`, asks: `open` },
    owner: { kind: `owner` },
    work: { kind: `work` },
    plan: undefined,
    ship: undefined,
    check: undefined,
} as const satisfies Record<string, Pick<LeftOpenItem, "kind" | "asks"> | undefined>;
type SortedKind = keyof typeof KINDS;
const isKind = (word: string | undefined): word is SortedKind => word !== undefined && Object.hasOwn(KINDS, word);

/** An item and what kind it is, or the number an earlier one that still stands was listed under. */
export type SortedItem = { readonly kind: SortedKind; readonly text: string } | { readonly kept: number };
/** What is still open; `none` when the reply says nothing is. */
export type Sorted = readonly SortedItem[] | "none";

const SORTED_LINE = /^\s*(?:[-*•]|\d+[.)])?\s*\**(yesno|ask|owner|work|plan|ship|check|kept)\**\s*[:—–-]\s*(.+?)\s*$/iu;
// The numbers a `kept` line opens with; one that goes on to tell the item again names it all the same.
const NUMBERS = /^\W*(\d+(?:(?:\s*,\s*|\s+(?:and|&)\s+)\d+)*)(?!\d)/u;

const EMPTY = /^\W*(?:none|nothing|n\/a)\W*$/iu;

export const SORT_ANSWER = {
    what: `a list of what is still open`,
    read: (reply: string): Sorted => {
        if (/^\W*none\b/iu.test(reply.trim())) {
            return `none`;
        }
        const listed = reply.split(`\n`).flatMap((line): SortedItem[] => {
            const match = SORTED_LINE.exec(line);
            const kind = match?.[1]?.toLowerCase();
            const text = match?.[2]?.replaceAll(/\*\*|`/gu, ``).trim();
            if (text === undefined || text === ``) {
                return [];
            }
            if (kind === `kept`) {
                return (NUMBERS.exec(text)?.[1]?.match(/\d+/gu) ?? [text]).map((number) => ({ kept: Number(number) }));
            }
            return isKind(kind) ? [{ kind, text }] : [];
        });
        // Small models fill in every kind ("work: None"); a list of nothing else says nothing is open.
        const named = listed.filter((item) => (`kept` in item ? Number.isInteger(item.kept) : !EMPTY.test(item.text)));
        return listed.length > 0 && named.length === 0 ? `none` : named;
    },
    unusable: (value: Sorted): string | undefined => (value !== `none` && value.length === 0 ? `listed nothing as "kind: item" or NONE` : undefined),
} satisfies RoleAnswer<Sorted>;

const wordOf = ({ kind, asks }: LeftOpenItem): string => (asks === undefined ? (kind ?? `unsorted`) : asks === `yes-no` ? `yesno` : `ask`);
const kindWords = (item: LeftOpenItem): string => `${wordOf(item)}: ${item.text}`;

export const sortPrompt = ({ closing, earlier, goesOn }: SortAsk): string =>
    [
        `A coding agent ended a turn with the reply below. List what is left for its reader to answer, do or ask for, one item per line, each as one of:`,
        `yesno: <question> a question the reply itself asks the reader that yes or no answers, written as that question`,
        `ask: <question>   any other question, choice or decision it leaves to the reader, written as a question that names the choices`,
        `owner: <item>     something only the reader can do with their own hands: sign in, pay, press or look at something on their own device. Never a decision`,
        `work: <item>      something more it will not do unless told, also where it asks whether to: an offer ("I can also…", "Want me to also…?"), work it left out, or a bug or wrong text it found and left as it is, whoever caused it`,
        `plan: <item>      something it is doing, has queued or says comes next or later: its own steps, and what its subagents are at or will be`,
        `ship: <item>      its finished work still to commit, land, merge, push, deploy, release, update, rebuild or restart, whoever does it, and asking whether to`,
        `check: <item>     a check, test or look it did not do, a check that was failing already, a limit it only mentions`,
        ...(earlier.length === 0
            ? []
            : [`kept: <numbers>   the items under OPEN BEFORE THIS TURN that still stand, not one the reply shows done, answers or takes up, by their numbers alone ("kept: 1, 3"), never written out again`]),
        `Name each thing once, under the kind that fits it best. Write it as one plain sentence of at most 25 words, in the language of the reply, for someone who has read nothing else: say what it is about, never only a branch name, an id or a step's code.`,
        `Leave out what the reply shows done, a question the reply answers itself, and what it says it is watching or waiting for and will then do by itself.`,
        `Write no line for a kind with nothing in it. If nothing is left, reply NONE.`,
        ...(goesOn ? [``, `The agent is not finished: what it started is still at work, and it goes on by itself after this reply.`] : []),
        ...(earlier.length === 0 ? [] : [``, `OPEN BEFORE THIS TURN:`, ...earlier.map((item, index) => `${String(index + 1)}. ${kindWords(item)}`)]),
        ``,
        `THE REPLY THAT ENDED THE TURN:`,
        `---`,
        closing.length > CLOSING_CHARS ? `…${closing.slice(-CLOSING_CHARS)}` : closing,
        `---`,
    ].join(`\n`);

/** What the reaction reads and does, as plain doors the boot fills (bootstrap/left-open-wiring.ts). */
export interface LeftOpenDeps {
    readonly entryOf: (conversationId: string) => PersistedAgent | undefined;
    // Whether something else decides when this conversation is done: a loop judging its own rounds.
    readonly looped: (conversationId: string) => boolean;
    // Whether it runs again with nobody pressing anything: what it started still works, or a watch of its own is set.
    readonly goesOn: (conversationId: string) => boolean;
    // Whether what it did is in the workspace already, by its own land as this turn closed or one before it.
    readonly landed: (conversationId: string) => boolean;
    // Undefined when no model is set for the job, or it could not answer.
    readonly sort: (conversationId: string, ask: SortAsk) => Promise<Sorted | undefined>;
    readonly record: (conversationId: string, leftOpen: LeftOpen | undefined) => Promise<void>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// What waits on a person first, so a long list is never cut at a question.
const itemsOf = (listed: readonly Omit<LeftOpenItem, "id">[]): LeftOpenItem[] => {
    const items = new Map<string, LeftOpenItem>();
    for (const item of listed) {
        const id = leftOpenId(item.text);
        if (!items.has(id)) {
            items.set(id, { id, ...item });
        }
    }
    const [forYou, rest] = [[...items.values()].filter(({ kind }) => kind === `owner`), [...items.values()].filter(({ kind }) => kind !== `owner`)];
    return [...forYou, ...rest].slice(0, MAX_ITEMS);
};

// How a sorted item is kept, undefined for one that is not. A decision a model filed as an errand is still a question.
const writtenDown = ({ kind, text }: Extract<SortedItem, { readonly kind: SortedKind }>): Omit<LeftOpenItem, "id"> | undefined => {
    const as = kind === `owner` && asksChoice(text) ? KINDS.ask : KINDS[kind];
    return as === undefined || onlyShips(text) ? undefined : { text, ...as };
};

/**
 * What stays open after a turn: the sort's questions, errands and work when it answered, less what only ships; with no
 * answer, the closing's own lines where it named any, a question among them as one, else what was open before, which a
 * closing silent on it leaves standing.
 */
export const stillOpen = (part: string | undefined, earlier: readonly LeftOpenItem[], sorted: Sorted | undefined): LeftOpenItem[] => {
    if (sorted === `none`) {
        return [];
    }
    if (sorted !== undefined) {
        return itemsOf(sorted.flatMap((item) => (`kept` in item ? (earlier[item.kept - 1] ?? []) : (writtenDown(item) ?? []))));
    }
    return part === undefined ? [...earlier] : itemsOf(leftOpenLines(part).map((text) => (text.endsWith(`?`) ? { text, ...KINDS.ask } : { text })));
};

// What was open before this turn and may still be. A person who wrote since has read what was asked of them and said what
// they wanted to, in their own words: a question they passed over is asked again by a closing that still needs it. Words
// the app composed for a press (`errand`) answer nothing.
const stillAsked = (entry: PersistedAgent, settled: DomainEventMap["run.settled"]): LeftOpenItem[] => {
    const earlier = leftOpenAsks(entry.leftOpen)?.items ?? [];
    return settled.speaker?.kind === `person` && settled.errand === undefined ? earlier.filter(({ asks }) => asks === undefined) : earlier;
};

// A turn whose closing is its own account: ended by itself, on a conversation a person reads. A spawned child reports to
// its parent, which carries what it left in its own closing; an extension's job answers to the extension; a loop's
// round is judged by the loop.
const eligible = (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): PersistedAgent | undefined => {
    const entry = deps.entryOf(settled.conversationId);
    if (
        entry === undefined ||
        settled.failure !== undefined ||
        settled.stopped === true ||
        settled.rerun !== undefined ||
        entry.archivedAt !== undefined ||
        worktreeOf(entry)?.parent !== undefined ||
        entry.identity.fresh?.by !== undefined ||
        entry.identity.extension !== undefined ||
        deps.looped(settled.conversationId)
    ) {
        return undefined;
    }
    return entry;
};

/**
 * A person's "not needed": the named items taken off (every one when none is named), undefined once none is left, the
 * held list itself when no item named is on it. A later turn's closing that names one again brings it back.
 */
export const setAside = (held: LeftOpen | undefined, items?: readonly string[]): LeftOpen | undefined => {
    if (held === undefined) {
        return undefined;
    }
    const [first, ...rest] = items === undefined ? [] : held.items.filter((item) => !items.includes(item.id));
    if (first === undefined) {
        return undefined;
    }
    return rest.length + 1 === held.items.length ? held : { ...held, items: [first, ...rest] };
};

/**
 * What a land or a push settles by happening: an item asking a person for that step alone comes off, so nobody has to tell
 * an agent "landed" about a land the sandbox ran.
 */
export const whatHappened = (held: LeftOpen | undefined, happened: Happened): LeftOpen | undefined => {
    const met = held?.items.filter(({ kind, text }) => kind === `owner` && metBy(text, happened)).map(({ id }) => id) ?? [];
    return met.length === 0 ? held : setAside(held, met);
};

/** One settled run, read: what it left open written on its record, or cleared once nothing is. */
export const onRunSettled = async (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): Promise<LeftOpen | undefined> => {
    const entry = eligible(deps, settled);
    if (entry === undefined) {
        return undefined;
    }
    const part = leftOpenPart(settled.closing);
    const earlier = stillAsked(entry, settled);
    if (part === undefined && earlier.length === 0 && entry.leftOpen === undefined) {
        return undefined;
    }
    // A closing that says outright nothing is left needs no model to clear what was; nor does one that names nothing with
    // every earlier question answered. A small model asked anyway kept what the closing had just said was done.
    const settledAll = part === undefined && (earlier.length === 0 || saysNothingLeft(settled.closing));
    const sorted = settledAll ? `none` : await deps.sort(settled.conversationId, { closing: settled.closing, earlier, goesOn: deps.goesOn(settled.conversationId) });
    const items = stillOpen(part, earlier, sorted);
    const named = items.length === 0 ? undefined : { at: deps.now(), run: settled.run, items };
    const leftOpen = deps.landed(settled.conversationId) ? whatHappened(named, `land`) : named;
    deps.logger.info(
        { conversationId: settled.conversationId, run: settled.run, items: items.length, forYou: leftOpenForYou(leftOpen).length, sorted: sorted !== undefined },
        "left open: the turn's closing was read",
    );
    await deps.record(settled.conversationId, leftOpen);
    return leftOpen;
};
