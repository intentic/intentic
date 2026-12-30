import { oneLine } from "@intentic/base/one-line";
import { type AgentSetAsideLeftOpen, type LeftOpen, type LeftOpenCard, leftOpenAnswerIsErrand, leftOpenAsks, leftOpenAsksChoice, leftOpenForYou, type LeftOpenItem, type LeftOpenPick, leftOpenSettles } from "@intentic/sandbox-contract/schemas/agents";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import type { Logger } from "pino";
import { supervisorOf } from "../../auth/principal.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import type { RoleAnswer } from "../../engines/role-answer.js";
import { opt } from "../../opt.js";
import { type LeftOpenAnswered, type LeftOpenHeld, type PersistedAgent, worktreeOf } from "../registry/agents-store.js";
import {
    asksForSecret,
    asksYesNo,
    type Happened,
    leavesUndone,
    leftOpenId,
    leftOpenLines,
    leftOpenPart,
    MAX_ITEMS,
    metBy,
    namesCard,
    namedBy,
    onlyShips,
    questionsIn,
    readBack,
    sameMatter,
    saysNothingLeft,
} from "./left-open-read.js";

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

   One thing, one line: the question where the reply asks about it. For a day (2026-12-25) `work` took what the reply did
   not do "also where it asks whether to", so "Should I also clear the caches?" was a `yesno` and a `work` at once, and a
   small model wrote both: 46 of the 81 closings read that day filled both lists, and a No to the question left its twin
   offered. The ask now gives a thing asked about to the question alone, and itemsOf drops an offer a question names.

   The reader's answers include work they took up. In kale-3zjv (2026-12-29) the reply reported all three fixes done
   but all three were still listed alongside two new bugs. The composer leaves offers in place while their
   message can still be taken back. Once it runs, stillAsked moves those rows out of the numbered list and into the
   answers. What the sort copies back out of those answers is dropped here (closed), but only where the closing neither asks
   about it nor says it was not done: the reader was told nothing else of a task they had asked for.

   ANSWERED ONCE IS ANSWERED. A closing goes on mentioning what its reader turned down ("this still needs a restart: tell me
   when one suits you"), and until 2026-12-26 a No came back on the next card as a question. A No, a Skip or a You decide
   therefore stands however the closing mentions the thing, a secret among them, until it is asked for outright again.

   A STEP SENT BACK UNANSWERED IS ASKED FOR AGAIN, NOT CARRIED (2026-12-28, needle-7w3t). The reader answered one row of two and
   showed how the other had failed; the closing asked for its next step ("Press Try again on that card") and the job listed
   that and kept the old row too ("Add the runner…"), which did still stand. So one act was asked for twice, and a step no
   closing spoke of again stood until somebody pressed Skip. Telling the job to leave out what it had put in new words
   changed nothing: the same answer in one replay of three, before and after. The agent has been told such a step has no
   answer, as it has of a question, so its closing says what it still needs, in its own words, and those alone are listed
   (stillAsked). The job is not shown the row sent back either (readBack): it copied "Press Build to choose a design" out of
   the message under a closing that said the design was built. A closing on the way that asks for nothing has not come to
   it yet, and there the step stands (stillNeeded).

   ONLY WHAT IT ASKS FOR IS THE READER'S. Of the 70 things to do that were answered from this list from 25 to 28 December, 18 were
   handed straight back ("You do it") and 17 left without an answer: "move the disk to an SSD if the host has one" was advice, and
   "this needs your sudo password" a fact about work nobody had asked for yet. So `owner` is what the reply asks for, and what it
   only remarks is `work`, with what it would need of the reader said in the item.

   A SECRET IS GIVEN, NEVER TYPED (2026-12-28). "Provide sudo password" stood with a text field, whose words go out as a chat
   message. An item that takes one says so (`secret`), and its field gives the value to the store and writes only the reference.

   AN ANSWER NOTHING FOLLOWS FROM OPENS NO TURN (2026-12-30, a-tracked-check-my9trkas1g). Every answer but Skip was a message,
   so "Turn on phone notifications → Done." was a turn that looked whether they were on. Of the seven messages with a Done in
   the conversations read, four held nothing else: 1 to 5 minutes and $0.18 to $0.53 each, to be told "your publish worked".
   But "Plug the phone in → Done." is what the agent waits for. The reply says which it is, so the job writes what the agent
   does next behind each step, and behind each yes-or-no question what it does after a no, and "nothing" there is `ends`.
   Kinds of their own for the two (`last`, `extra`) were tried on 60 closings first: the model that does this job wrote none
   of some 30 offers as one. Asked this way it was right on all but the odd one, which goes as a message still. The agent is
   told with its next turn, whatever starts it (answered-note.ts), or it would ask again.

   A CARD IS SHOWN, NOT RETOLD (2026-12-28). "Answer fawn-8r92's approval card" was a row with Done and You do it beside it, while
   the card stood in another chat. The job is told which cards wait (`cards`): one this conversation raised is in its chat
   already, so the item goes, and one of another conversation the reply names is kept as that card (`card`), off the list once
   it is answered (cardAnswered).

   Until 2026-12-24 every kept item raised the card: of 93 closings read over two days 82 did, about half of them for work
   nobody had to answer for, and the owner answered nearly all the rest in one breath ("1. Yes. 2. Do it yourself.").

   Shipping was a kept kind (`rollout`) until 2026-12-22, when the owner asked for it gone: this workspace lands, commits
   and deploys everything, so "needs a deploy" is a fact of every turn. An audit of that day's and the day before's 44
   closings found it under the other kinds too ("owner: commit changes"), so the ask names each step of it and onlyShips
   takes out what still slips through. A kind for asides was tried against the same closings and left out: both models
   filed real bugs there ("Still open (not fixed)", four of them). */

// The tail of a closing the job reads: the open part is near its end, and the rest is context.
const CLOSING_CHARS = 6_000;
// As much of what the reader wrote: an answer comes first in it, and a pasted log after.
const SAID_CHARS = 1_500;
// How many answers are remembered, and how much of one's own words: a closing mentions what was lately talked about.
const ANSWERS_KEPT = 12;
const ANSWER_CHARS = 240;

/** A card that waits on a person as a closing is read: this conversation's own, or one of another it names. */
export interface WaitingCard {
    /** What it asks, as the job is told it. */
    readonly words: string;
    /** Where it waits, for one another conversation raised; absent for one of this conversation, which its own chat shows. */
    readonly elsewhere?: LeftOpenCard | undefined;
}

/** What the job is asked to sort. */
export interface SortAsk {
    readonly closing: string;
    readonly earlier: readonly LeftOpenItem[];
    // Whether the agent runs again by itself after this closing (LeftOpenDeps.goesOn).
    readonly goesOn: boolean;
    // What the reader wrote to the turn this closing ends, and what they answered of what earlier ones left open.
    readonly said?: string | undefined;
    readonly answers?: readonly LeftOpenAnswered[] | undefined;
    // The questions that stood when they wrote it, which it may answer by number or in passing.
    readonly asked?: readonly string[] | undefined;
    readonly cards?: readonly WaitingCard[] | undefined;
}

// What the job sorts into, and what each is written down as; one with nothing there is dropped (stillOpen).
const KINDS = {
    yesno: { kind: `owner`, asks: `yes-no` },
    ask: { kind: `owner`, asks: `open` },
    secret: { kind: `owner`, secret: true },
    owner: { kind: `owner` },
    work: { kind: `work` },
    plan: undefined,
    ship: undefined,
    check: undefined,
} as const satisfies Record<string, Pick<LeftOpenItem, "kind" | "asks" | "secret"> | undefined>;
type SortedKind = keyof typeof KINDS;
const isKind = (word: string | undefined): word is SortedKind => word !== undefined && Object.hasOwn(KINDS, word);

/**
 * An item and what kind it is, with `ends` where the agent does nothing after its answer, or the number an earlier one that still
 * stands, or a card that waits, was listed under.
 */
export type SortedItem = { readonly kind: SortedKind; readonly text: string; readonly ends?: true } | { readonly kept: number } | { readonly card: number };
/** What is still open; `none` when the reply says nothing is. */
export type Sorted = readonly SortedItem[] | "none";

const SORTED_LINE = /^\s*(?:[-*•]|\d+[.)])?\s*\**(yesno|ask|secret|owner|work|plan|ship|check|kept|card)\**\s*[:—–-]\s*(.+?)\s*$/iu;
// The numbers a `kept` or `card` line opens with; one that goes on to tell the item again names it all the same.
const NUMBERS = /^\W*(\d+(?:(?:\s*,\s*|\s+(?:and|&)\s+)\d+)*)(?!\d)/u;

const EMPTY = /^\W*(?:none|nothing|n\/a)\W*$/iu;
// What the agent does next, at the end of a question or a step: "Turn on notifications => nothing".
const AFTER = /\s*=>\s*((?:(?!=>).)*)$/u;
const NOTHING = /^\W*(?:(?:does )?nothing|none|n\/a)\b/iu;
// How a no that changes nothing is written as well: "=> leaves the header as it is".
const AS_IT_IS = /^\W*(?:leaves|keeps|makes no changes?)\b/iu;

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
            if (kind === `kept` || kind === `card`) {
                const numbers = (NUMBERS.exec(text)?.[1]?.match(/\d+/gu) ?? [text]).map(Number);
                return numbers.map((number) => (kind === `kept` ? { kept: number } : { card: number }));
            }
            if (!isKind(kind)) {
                return [];
            }
            const after = AFTER.exec(text);
            const next = after?.[1] ?? ``;
            const item = { kind, text: after === null ? text : text.slice(0, after.index) };
            const ends = kind === `yesno` ? NOTHING.test(next) || AS_IT_IS.test(next) : kind === `owner` && NOTHING.test(next);
            return [ends ? { ...item, ends } : item];
        });
        // Small models fill in every kind ("work: None"); a list of nothing else says nothing is open.
        const named = listed.filter((item) => {
            if (`text` in item) {
                return !EMPTY.test(item.text);
            }
            return Number.isInteger(`kept` in item ? item.kept : item.card);
        });
        return listed.length > 0 && named.length === 0 ? `none` : named;
    },
    unusable: (value: Sorted): string | undefined => (value !== `none` && value.length === 0 ? `listed nothing as "kind: item" or NONE` : undefined),
} satisfies RoleAnswer<Sorted>;

const wordOf = ({ kind, asks, secret }: LeftOpenItem): string => {
    if (asks !== undefined) {
        return asks === `yes-no` ? `yesno` : `ask`;
    }
    return kind === `owner` && secret === true ? `secret` : (kind ?? `unsorted`);
};
const kindWords = (item: LeftOpenItem): string => `${wordOf(item)}: ${item.text}`;

const PICKED = {
    yes: `yes`,
    no: `no`,
    decide: `you decide`,
    done: `I have done it`,
    doIt: `you do it`,
    do: `do it`,
    skip: `not needed`,
} as const satisfies Record<LeftOpenPick, string>;
/** An answer as a model is told it, a line of a list. */
export const answerWords = ({ text, pick, words }: LeftOpenAnswered): string =>
    `- ${text} → ${[pick === undefined ? `` : PICKED[pick], words ?? ``].filter((part) => part !== ``).join(`. `) || `answered or turned down`}`;

export const sortPrompt = ({ closing, earlier, goesOn, said, answers = [], asked = [], cards = [] }: SortAsk): string =>
    [
        `A coding agent ended a turn with the reply below. List what is left for its reader to answer, do or ask for, one item per line, each as one of:`,
        `yesno: <question> => <what the agent does after a no>   a question the reply itself asks the reader that yes or no answers ("Should I…?", "Can I…?"), written as that question. A no that only leaves things as they are is "nothing": "Should I also clear the caches? => nothing", but "Do you still use the old runner? => removes it"`,
        `ask: <question>   a question, choice or decision it leaves to the reader that yes or no does not answer, written as a question that names the choices`,
        `secret: <item>    a password, key, token or code it asks the reader to give it now, naming what it opens`,
        `owner: <item> => <the agent's own next step once the reader has done it>   something it asks the reader to do now that only their own hands can: sign in, pay, press or try something on their own device. Never a decision, a look it only says nobody has had, nor what it only advises, says would help or puts under an "if": those are work. The next step is what the agent itself then does, never what the reader's step brings about, and "nothing" where the reply names none: "Turn on notifications in the app => nothing", "Switch the nightly job to automatic => nothing", but "Plug the phone in => installs the app", "Tell me when the parcel arrives => closes the order"`,
        `work: <item>      something more it will not do unless told and has no question about: an offer in passing, also one worded as a question ("I can also…", "Want me to also…?"), advice, work it left out, or a bug or wrong text it found and left as it is, whoever caused it. Where it says what that needs from the reader (a password, a restart), so does the item`,
        `plan: <item>      something it is doing, has queued or says comes next or later: its own steps, and what its subagents are at or will be`,
        `ship: <item>      its finished work still to accept, commit, land, merge, push, deploy, release, update, rebuild or restart, whoever does it, and asking whether to`,
        `check: <item>     a check, test or look it did not do, on the reader's own device too, a check that was failing already, a limit it only mentions`,
        ...(earlier.length === 0
            ? []
            : [`kept: <numbers>   the items under OPEN BEFORE THIS TURN that still stand, not one the reply shows done, answers or takes up, by their numbers alone ("kept: 1, 3"), never written out again`]),
        ...(cards.length === 0
            ? []
            : [`card: <number>     a card under CARDS WAITING that the reply asks the reader to answer or whose question it puts to them itself, by its number alone, in place of any yesno, ask or owner line for the same`]),
        `Name each thing once. What a yesno or ask line asks about has that line alone: no work line for doing it or for what follows from the answer, and no owner line for giving the answer. "Should I drop the old column?" is one yesno line, with no "work: drop the old column" beside it.`,
        `Write each as one plain sentence of at most 25 words, in the language of the reply, for someone who has read nothing else: say what it is about, never only a branch name, an id or a step's code.`,
        `Leave out what the reply shows done, a question the reply answers itself, and what it says it is watching or waiting for and will then do by itself.`,
        ...(said === undefined && answers.length === 0
            ? []
            : [
                  `Leave out what the reader has answered, asked for or turned down already, also where the reply still mentions it or says how to come back to it ("tell me when it suits you"). List one again only where the reply itself puts it to them again as a question, or where what they wrote does not speak to it and the reply still waits for it.`,
              ]),
        `Write no line for a kind with nothing in it. If nothing is left, reply NONE.`,
        ...(goesOn ? [``, `The agent is not finished: what it started is still at work, and it goes on by itself after this reply.`] : []),
        ...(earlier.length === 0 ? [] : [``, `OPEN BEFORE THIS TURN:`, ...earlier.map((item, index) => `${String(index + 1)}. ${kindWords(item)}`)]),
        ...(cards.length === 0 ? [] : [``, `CARDS WAITING:`, ...cards.map(({ words }, index) => `${String(index + 1)}. ${words}`)]),
        ...(answers.length === 0 ? [] : [``, `ANSWERED BY THE READER ALREADY:`, ...answers.map(answerWords)]),
        ...(asked.length === 0 ? [] : [``, `ASKED OF THE READER BEFORE THEY WROTE WHAT FOLLOWS:`, ...asked.map((question, index) => `${String(index + 1)}. ${question}`)]),
        ...(said === undefined ? [] : [``, `WHAT THE READER WROTE, WHICH THE REPLY ANSWERS:`, `---`, oneLine(said, SAID_CHARS), `---`]),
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
    // The cards that wait on a person now: this conversation's, and those of other conversations its closing names.
    readonly cards: (conversationId: string, closing: string) => Promise<readonly WaitingCard[]>;
    // Undefined when no model is set for the job, or it could not answer.
    readonly sort: (conversationId: string, ask: SortAsk) => Promise<Sorted | undefined>;
    readonly record: (conversationId: string, change: (held: LeftOpenHeld) => LeftOpenHeld) => Promise<void>;
    // Whether the list on the record is one the reader has written since, kept off the card until this closing is read.
    readonly stale: (conversationId: string, stale: boolean) => void;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// A question yes or no answers gets those presses, however the model filed it: of the 14 the sandbox's own small model called
// open in a replay of real closings, 10 were "can I delete…", "do you want…", and stood there with a text field alone.
// What waits on a person first, so a long list is never cut at a question. What one of those lines already names is not
// offered under it as well: a small model lists the act beside the question about it, whatever the ask says.
type Candidate = Omit<LeftOpenItem, "id">;
const itemsOf = (listed: readonly Candidate[], closed?: (item: Candidate) => boolean): LeftOpenItem[] => {
    const items = new Map<string, LeftOpenItem>();
    for (const item of listed) {
        const id = leftOpenId(item.text);
        if (items.has(id)) {
            continue;
        }
        const { ends, ...rest } = item;
        const secret = item.card === undefined && item.asks !== `yes-no` && asksForSecret(item.text, item.kind === `work`);
        const candidate: LeftOpenItem = {
            id,
            ...rest,
            ...(item.asks === `open` && asksYesNo(item.text) ? { asks: `yes-no` } : {}),
            // What is handed over is for the agent to use.
            ...(secret ? { secret: true } : opt("ends", ends)),
        };
        if (!closed?.(candidate)) {
            items.set(id, candidate);
        }
    }
    const forYou = [...items.values()].filter(({ kind }) => kind === `owner`);
    const rest = [...items.values()].filter(({ kind, text }) => kind !== `owner` && !forYou.some((asked) => namedBy(asked.text, text)));
    return [...forYou, ...rest].slice(0, MAX_ITEMS);
};

// A card that waits as an item: none for this conversation's own, which stands over its message box already.
const cardItem = (card: WaitingCard | undefined): Omit<LeftOpenItem, "id"> | undefined =>
    card?.elsewhere === undefined ? undefined : { text: card.words, kind: `owner`, card: card.elsewhere };

// How a sorted item is kept, undefined for one that is not. A decision a model filed as an errand is still a question, and
// one that is only the answering of a card that waits is that card.
const writtenDown = ({ kind, text, ends }: Extract<SortedItem, { readonly kind: SortedKind }>, cards: readonly WaitingCard[]): Omit<LeftOpenItem, "id"> | undefined => {
    const asksAnswer = kind === `owner` || kind === `ask` || kind === `yesno`;
    const named = asksAnswer ? namesCard(text, cards.map(({ words }) => words)) : undefined;
    if (named !== undefined) {
        return cardItem(cards[named]);
    }
    const as = (kind === `owner` || kind === `ask`) && leftOpenAnswerIsErrand(text) ? KINDS.owner : kind === `owner` && leftOpenAsksChoice(text) ? KINDS.ask : KINDS[kind];
    return as === undefined || onlyShips(text) ? undefined : { text, ...as, ...opt("ends", as === KINDS.ask ? undefined : ends) };
};

/**
 * What stays open after a turn: the sort's questions, errands and work when it answered, less what only ships; with no
 * answer, the closing's own lines where it named any, a question among them as one, else what was open before, which a
 * closing silent on it leaves standing.
 */
export const stillOpen = (
    part: string | undefined,
    earlier: readonly LeftOpenItem[],
    sorted: Sorted | undefined,
    cards: readonly WaitingCard[] = [],
    closed?: (item: Candidate) => boolean,
): LeftOpenItem[] => {
    if (sorted === `none`) {
        return [];
    }
    if (sorted !== undefined) {
        // The composer shows one item. Put new questions and offers ahead of carried ones within each group.
        const ordered = sorted.toSorted((a, b) => Number("kept" in a) - Number("kept" in b));
        return itemsOf(
            ordered.flatMap((item) => {
                if ("kept" in item) {
                    return earlier[item.kept - 1] ?? [];
                }
                return ("card" in item ? cardItem(cards[item.card - 1]) : writtenDown(item, cards)) ?? [];
            }),
            closed,
        );
    }
    return part === undefined
        ? [...earlier]
        : itemsOf(
              leftOpenLines(part).map((text) => (text.endsWith(`?`) ? { text, ...KINDS.ask } : { text })),
              closed,
          );
};

// The UI records presses separately, except for offers and answers placed in an editable draft. Read those from
// the message that actually ran. Unanswered questions are for the reply to ask again. An untouched offer stays.
const stillAsked = (entry: PersistedAgent, said: string | undefined) => {
    const items = leftOpenAsks(entry.leftOpen)?.items ?? [];
    const heard = said === undefined ? undefined : readBack(said, items);
    const earlier: LeftOpenItem[] = [];
    const passedOver: LeftOpenItem[] = [];
    const sent: LeftOpenAnswered[] = [];
    const asked: string[] = [];
    for (const item of items) {
        const { text } = item;
        const answer = heard?.sent.get(item.id);
        if (answer !== undefined) {
            sent.push({ text, ...answer, ...opt("words", answer.words === undefined ? undefined : oneLine(answer.words, ANSWER_CHARS)) });
        } else if (item.kind === "owner" && heard?.unanswered.includes(text)) {
            if (item.asks === undefined) {
                passedOver.push(item);
            }
        } else if (item.asks !== undefined && said !== undefined) {
            asked.push(text);
        } else {
            earlier.push(item);
        }
    }
    return { earlier, passedOver, sent, asked, words: heard?.words };
};

// What a closing left with the steps the reader passed over: gone where it says what it needs of them now, or is an ending
// that needs nothing. One on the way that asks for nothing, or that no model read, has not said.
const stillNeeded = (items: LeftOpenItem[], passedOver: readonly LeftOpenItem[], ended: boolean): LeftOpenItem[] =>
    ended || items.some(({ kind }) => kind !== `work`) ? items : [...passedOver, ...items].slice(0, MAX_ITEMS);

// Turned down, or left to the agent, with nothing added: the reader is done with it, whatever the closing says of it, short of
// asking it outright.
const isDeclined = ({ pick, words }: LeftOpenAnswered): boolean => words === undefined && (pick === "no" || pick === "skip" || pick === "decide");

// Whether an item only tells again what the reader has answered. A closing that asks about it outright, in whatever words,
// asks it anew, and one that says a task they handed over was not done, or gives an errand out again, leaves it open: an
// item hidden costs more than one repeated. Of a task taken up the question has to name the task itself: "Read Grok dollar
// cost?" shares half its words with the finished "Read Grok token usage".
const closed = (answers: readonly LeftOpenAnswered[], closing: string, part: string | undefined): ((item: Candidate) => boolean) => {
    const asked = questionsIn(closing);
    const named = (part?.split("\n") ?? []).filter((line) => !/\?\W*$/u.test(line));
    return ({ text, kind, asks, card, secret }) => {
        if (card !== undefined) {
            return false;
        }
        // The last word on it, since one turned down once may have been taken up later.
        const answer = answers.findLast((one) => namedBy(one.text, text));
        if (answer === undefined) {
            return false;
        }
        const declined = isDeclined(answer);
        if (asked.some((question) => (declined || kind === "owner" ? sameMatter : namedBy)(question, text))) {
            return false;
        }
        // A secret asked for again may be one that did not work, so only one turned down is over.
        if (declined || (secret === true && kind === "owner")) {
            return declined;
        }
        const task = answer.pick === "do" || answer.pick === "doIt";
        return !named.some((line) => sameMatter(line, text)) && !leavesUndone(closing, text, { task, errand: kind === "owner" && asks === undefined });
    };
};

// A turn whose closing is its own account: ended by itself, on a conversation a person reads. A spawned child reports to
// its parent, which carries what it left in its own closing; an extension's job answers to the extension; a loop's
// round is judged by the loop. Who a child reports to is who started it (supervisorOf), not whose checkout it was cut from:
// a parent on a runner lends no checkout, so its children name none. On 2026-12-30 such a parent (pen-4uny) had workers
// sort old replies, the questions they listed were read as asked by them, and 43 of 62 put its finished card in Attention.
// The checkout still tells a session a person opened on another conversation's work, which nobody supervises.
const eligible = (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): PersistedAgent | undefined => {
    const entry = deps.entryOf(settled.conversationId);
    if (
        entry === undefined ||
        settled.failure !== undefined ||
        settled.stopped === true ||
        entry.archivedAt !== undefined ||
        supervisorOf(entry.identity) !== undefined ||
        worktreeOf(entry)?.parent !== undefined ||
        entry.identity.extension !== undefined ||
        deps.looped(settled.conversationId)
    ) {
        return undefined;
    }
    return entry;
};

/** The named items taken off (every one when none is named), undefined once none is left, the held list itself when no item named is on it. */
const setAside = (held: LeftOpen | undefined, items?: readonly string[]): LeftOpen | undefined => {
    if (held === undefined) {
        return undefined;
    }
    const [first, ...rest] = items === undefined ? [] : held.items.filter((item) => !items.includes(item.id));
    if (first === undefined) {
        return undefined;
    }
    return rest.length + 1 === held.items.length ? held : { ...held, items: [first, ...rest] };
};

// The answers held with newer ones after them: each question once, the last few.
const remembered = (held: readonly LeftOpenAnswered[] | undefined, given: readonly LeftOpenAnswered[]): LeftOpenAnswered[] =>
    [...(held ?? []).filter(({ text }) => !given.some((answer) => answer.text === text)), ...given].slice(-ANSWERS_KEPT);

/**
 * A person's answer to what was left open, "not needed" among them: the items taken off, and how each was answered remembered,
 * with when for one that settles by itself, which no message says (answered-note.ts).
 */
export const answered = (held: LeftOpenHeld, { items, answers }: Omit<AgentSetAsideLeftOpen, "id">, at: number): LeftOpenHeld => {
    const leftOpen = setAside(held.leftOpen, items);
    const off = held.leftOpen?.items.filter(({ id }) => !leftOpen?.items.some((item) => item.id === id)) ?? [];
    if (off.length === 0) {
        return held;
    }
    const given = off.map((item): LeftOpenAnswered => {
        const { pick, words = `` } = answers?.[item.id] ?? {};
        const answer = { text: item.text, ...opt("pick", pick), ...opt("words", words.trim() === `` ? undefined : oneLine(words, ANSWER_CHARS)) };
        return leftOpenSettles(item, answer) ? { ...answer, at } : answer;
    });
    return { leftOpen, leftOpenAnswered: remembered(held.leftOpenAnswered, given) };
};

/**
 * What a land or a push settles by happening: an item asking a person for that step alone comes off, so nobody has to tell
 * an agent "landed" about a land the sandbox ran.
 */
export const whatHappened = (held: LeftOpen | undefined, happened: Happened): LeftOpen | undefined => {
    const met = held?.items.filter(({ kind, text }) => kind === `owner` && metBy(text, happened)).map(({ id }) => id) ?? [];
    return met.length === 0 ? held : setAside(held, met);
};

const sameCard = (a: LeftOpenCard, b: LeftOpenCard): boolean => a.conversationId === b.conversationId && a.need === b.need;

/** What an answered card settles: an item that was only the answering of it comes off, in whichever conversation named it. */
export const cardAnswered = (held: LeftOpen | undefined, { conversationId, need }: LeftOpenCard): LeftOpen | undefined => {
    const isMet = ({ card }: LeftOpenItem): boolean => card?.conversationId === conversationId && (card.need === undefined || card.need === need);
    const met = held?.items.filter(isMet).map(({ id }) => id) ?? [];
    return met.length === 0 ? held : setAside(held, met);
};

// The record once a closing is read, including the answers in the message. An item taken off while the model
// read it stays off, and one asked anew stands without its old answer, which would close it at the next closing.
const readOnto =
    (before: LeftOpen | undefined, read: LeftOpen | undefined, given: readonly LeftOpenAnswered[]) =>
    (held: LeftOpenHeld): LeftOpenHeld => {
        const left = new Set(held.leftOpen?.items.map(({ id }) => id));
        const off = before?.items.filter(({ id }) => !left.has(id)).map(({ id }) => id) ?? [];
        const leftOpen = setAside(read, off);
        // A press that arrived during the sort knows the exact pick. Keep it over a reading of its message.
        const newAnswers = given.filter(({ text }) => !off.some((id) => id === leftOpenId(text)));
        const answers = newAnswers.length === 0 ? held.leftOpenAnswered : remembered(held.leftOpenAnswered, newAnswers);
        const standing = answers?.filter(({ text }) => !leftOpen?.items.some((item) => namedBy(text, item.text)));
        return { leftOpen, leftOpenAnswered: standing?.length === answers?.length ? answers : standing };
    };

/** A turn began: what a person's own words open leaves the list before it answered, or about to be. */
export const onRunStarted = (deps: Pick<LeftOpenDeps, "stale">, { conversationId, speaker, errand }: Pick<DomainEventMap["run.started"], "conversationId" | "speaker" | "errand">): void => {
    if (spokenByPerson(speaker) && errand === undefined) {
        deps.stale(conversationId, true);
    }
};

/** One settled run, read: what it left open written on its record, or cleared once nothing is. */
export const onRunSettled = async (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): Promise<LeftOpen | undefined> => {
    // One booked to run again carries the reader's words into the turn to come, whose closing is read.
    if (settled.rerun !== undefined) {
        return undefined;
    }
    if (settled.said !== undefined) {
        deps.stale(settled.conversationId, true);
    }
    try {
        return await readClosing(deps, settled);
    } finally {
        deps.stale(settled.conversationId, false);
    }
};

const readClosing = async (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): Promise<LeftOpen | undefined> => {
    const entry = eligible(deps, settled);
    if (entry === undefined) {
        return undefined;
    }
    const part = leftOpenPart(settled.closing);
    const { said } = settled;
    const { earlier, passedOver, sent, asked, words } = stillAsked(entry, said);
    if (part === undefined && earlier.length === 0 && entry.leftOpen === undefined) {
        return undefined;
    }
    // A closing that says outright nothing is left needs no model to clear what was; nor does one that names nothing with
    // every earlier question answered. A small model asked anyway kept what the closing had just said was done. A step passed
    // over is one the closing may ask for in words `part` does not know ("Press Try again on that card").
    // Keep reading after an offer was taken up. The reply may name a new follow-up in passing (cub-yg9z).
    const settledAll = part === undefined && (earlier.length + passedOver.length + sent.length === 0 || saysNothingLeft(settled.closing));
    const answers = remembered(entry.leftOpenAnswered, sent);
    const goesOn = deps.goesOn(settled.conversationId);
    const cards = settledAll ? [] : await deps.cards(settled.conversationId, settled.closing);
    const sorted = settledAll
        ? `none`
        : await deps.sort(settled.conversationId, { closing: settled.closing, earlier, goesOn, said: words, answers, asked, cards });
    const typed = asked.map((text): LeftOpenAnswered => ({ text, words: oneLine(said ?? ``, ANSWER_CHARS) }));
    const isClosed = closed([...answers, ...typed], settled.closing, part);
    const ended = settledAll || (sorted !== undefined && !goesOn);
    const open = stillNeeded(stillOpen(part, earlier, sorted, cards, isClosed), passedOver, ended);
    // A card answered while the model read, or since an earlier closing named it, has nothing left to ask.
    const waiting = open.some(({ card }) => card !== undefined) ? await deps.cards(settled.conversationId, open.map(({ card }) => card?.conversationId ?? ``).join(` `)) : [];
    const items = open.filter(({ card }) => card === undefined || waiting.some(({ elsewhere }) => elsewhere !== undefined && sameCard(elsewhere, card)));
    const named = items.length === 0 ? undefined : { at: deps.now(), run: settled.run, items };
    const leftOpen = deps.landed(settled.conversationId) ? whatHappened(named, `land`) : named;
    deps.logger.info(
        { conversationId: settled.conversationId, run: settled.run, items: items.length, forYou: leftOpenForYou(leftOpen).length, sorted: sorted !== undefined },
        "left open: the turn's closing was read",
    );
    await deps.record(settled.conversationId, readOnto(entry.leftOpen, leftOpen, [...sent, ...typed]));
    return leftOpen;
};
