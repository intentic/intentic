import { type LeftOpen, leftOpenAsks, type LeftOpenItem, type LeftOpenKind } from "@intentic/sandbox-contract/schemas/agents";
import type { Logger } from "pino";
import type { DomainEventMap } from "../../seams/domain-events.js";
import type { RoleAnswer } from "../../engines/role-answer.js";
import { type PersistedAgent, worktreeOf } from "../registry/agents-store.js";
import { leftOpenId, leftOpenLines, leftOpenPart, MAX_ITEMS, onlyShips } from "./left-open-read.js";

/* WHAT A TURN SAID IT LEFT UNDONE STAYS ON ITS CARD UNTIL SOMEBODY DEALS WITH IT. Agents close a turn with a "Still open"
   or "Not done" part, and a person skimming a long reply files the card as finished with it: the 2026-12-17 audit
   (conversation plate-8zb4) read every closing in this workspace and found 118 items of real work said to be left, never
   picked up again in that conversation, 51 of them still open in the code weeks later. Telling agents to finish was
   tried and taken out (knowledge/decision/no-patch-steering-of-agents.md): the agent's own account of what it left is
   right, and what was missing was anything keeping that account in front of a person.

   So nothing is asked of the agent. As each turn settles, its closing words are read (left-open-read.ts); when they
   speak of something not done, or earlier items still stand, the `left-open` job sorts them. Two kinds are kept: work,
   and what only a person can decide or do. The rest have a kind so the model has somewhere to put them, and are dropped:
   finished work that only has to land or deploy (`ship`), and a check not run or already failing (`check`). What is left is written
   on the record (`leftOpen`) and keeps the card out of Finished (agent-standing.ts `blocked`) until a later turn's
   closing shows it done, or a person sets it aside. With no model set for the job the closing's own lines stand
   unsorted.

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
}

// What the job sorts into: `work` and `owner` are listed, the rest dropped (stillOpen).
const KINDS = [`work`, `owner`, `ship`, `check`] as const;
type SortedKind = (typeof KINDS)[number];

/** Each still-open item and what kind it is; `none` when the reply says nothing is. */
export type Sorted = readonly { readonly kind: SortedKind; readonly text: string }[] | "none";

const SORTED_LINE = /^\s*(?:[-*•]|\d+[.)])?\s*\**(work|owner|ship|check)\**\s*[:—–-]\s*(.+?)\s*$/iu;

const EMPTY = /^\W*(?:none|nothing|n\/a)\W*$/iu;

export const SORT_ANSWER = {
    what: `a list of what is still open`,
    read: (reply: string): Sorted => {
        if (/^\W*none\b/iu.test(reply.trim())) {
            return `none`;
        }
        const listed = reply.split(`\n`).flatMap((line) => {
            const match = SORTED_LINE.exec(line);
            const kind = KINDS.find((known) => known === match?.[1]?.toLowerCase());
            const text = match?.[2]?.replaceAll(/\*\*|`/gu, ``).trim();
            return kind === undefined || text === undefined || text === `` ? [] : [{ kind, text }];
        });
        // Small models fill in every kind ("work: None"); a list of nothing else says nothing is open.
        const named = listed.filter(({ text }) => !EMPTY.test(text));
        return listed.length > 0 && named.length === 0 ? `none` : named;
    },
    unusable: (value: Sorted): string | undefined => (value !== `none` && value.length === 0 ? `listed nothing as "kind: item" or NONE` : undefined),
} satisfies RoleAnswer<Sorted>;

const kindWords = (item: LeftOpenItem): string => `${item.kind ?? `unsorted`}: ${item.text}`;

export const sortPrompt = ({ closing, earlier }: SortAsk): string =>
    [
        `A coding agent finished a turn. Say what is STILL OPEN now, one item per line, each as one of:`,
        `work: <item>      something it did not do, or a bug or wrong text it found and left as it is, whoever caused it`,
        `owner: <item>     a question it asks, or a decision or action only a person can take, other than shipping its work`,
        `ship: <item>      its finished work still to commit, land, merge, push, deploy, release, update, rebuild or restart, whoever does it`,
        `check: <item>     a check, test or look it did not do, a check that was failing already, an optional extra`,
        `Each item at most 25 words, naming the file, feature or command it is about. Leave out what the reply shows done.`,
        `Write no line for a kind with nothing in it. If nothing is still open, reply NONE.`,
        ...(earlier.length === 0
            ? []
            : [``, `OPEN BEFORE THIS TURN (still open unless the reply shows it done):`, ...earlier.map((item) => `- ${kindWords(item)}`)]),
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
    // Undefined when no model is set for the job, or it could not answer.
    readonly sort: (conversationId: string, ask: SortAsk) => Promise<Sorted | undefined>;
    readonly record: (conversationId: string, leftOpen: LeftOpen | undefined) => Promise<void>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

const itemsOf = (listed: readonly { readonly kind?: LeftOpenKind | undefined; readonly text: string }[]): LeftOpenItem[] => {
    const seen = new Set<string>();
    const items: LeftOpenItem[] = [];
    for (const { kind, text } of listed) {
        const id = leftOpenId(text);
        if (!seen.has(id)) {
            seen.add(id);
            items.push(kind === undefined ? { id, text } : { id, text, kind });
        }
    }
    return items.slice(0, MAX_ITEMS);
};

/**
 * What stays open after a turn: the sort's work and decisions when it answered, less what only ships; with no answer, the closing's
 * own lines where it named any, else what was open before, which a closing silent on it leaves standing.
 */
export const stillOpen = (part: string | undefined, earlier: readonly LeftOpenItem[], sorted: Sorted | undefined): LeftOpenItem[] => {
    if (sorted === `none`) {
        return [];
    }
    if (sorted !== undefined) {
        return itemsOf(sorted.flatMap(({ kind, text }) => ((kind === `work` || kind === `owner`) && !onlyShips(text) ? [{ kind, text }] : [])));
    }
    return part === undefined ? [...earlier] : itemsOf(leftOpenLines(part).map((text) => ({ text })));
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

/** One settled run, read: what it left open written on its record, or cleared once nothing is. */
export const onRunSettled = async (deps: LeftOpenDeps, settled: DomainEventMap["run.settled"]): Promise<LeftOpen | undefined> => {
    const entry = eligible(deps, settled);
    if (entry === undefined) {
        return undefined;
    }
    const part = leftOpenPart(settled.closing);
    const earlier = leftOpenAsks(entry.leftOpen)?.items ?? [];
    if (part === undefined && earlier.length === 0) {
        return undefined;
    }
    const sorted = await deps.sort(settled.conversationId, { closing: settled.closing, earlier });
    const items = stillOpen(part, earlier, sorted);
    const leftOpen = items.length === 0 ? undefined : { at: deps.now(), run: settled.run, items };
    deps.logger.info(
        { conversationId: settled.conversationId, run: settled.run, items: items.length, sorted: sorted !== undefined },
        "left open: the turn's closing was read",
    );
    await deps.record(settled.conversationId, leftOpen);
    return leftOpen;
};
