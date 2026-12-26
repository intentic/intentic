import {
    type AuthorHeads,
    checkServed,
    clipHeads,
    ENVELOPES_PAGE_MAX,
    EnvelopesPageSchema,
    gapsOf,
    HeadsAnswerSchema,
    type KeyHead,
    type KeySetState,
    laneOf,
    type Range,
    type RangesIn,
    rangesOf,
    type ServedEnvelope,
    spotCheck,
} from "@intentic/network-protocol";
import { type Holder, readDoor } from "../authors.js";
import type { PeerNet } from "../../peers/net.js";
import type { NodeStore } from "../node-store.js";
import { suiteVerify } from "../suite-verify.js";

/* ONE AUTHOR READ FROM ITS HOLDERS, in the order given (its own node, its shelters, then any other): from each, its heads
   for the author, cut to the key set; then, per device key, the counts this node lacks among those the holder says it
   holds, page by page, every envelope and every husk checked against the key set before it is kept (a husk verifies on
   its own: its count is accounted for, and what it carried is gone). What the node keeps of them settles as the author's
   records say (node-store.ts): a version a later one replaced, or one a DeleteAction covers, is kept as its husk. A
   later holder fills what an earlier one did not serve.
   A few counts this node already holds are asked again of each holder (a spot check): another envelope at a count held
   is a duplicate, kept beside the first so the key shows flagged. Nothing here holds the source: what does not verify is
   left out and said. */

const ENVELOPES_PER_READ = 2000;
const SPOT_CHECKS_PER_KEY = 4;

export interface ReadDeps {
    readonly node: NodeStore;
    readonly net: Pick<PeerNet, `get`>;
    readonly now: () => number;
}

export interface HoldersRead {
    // The holders that answered, in the order asked.
    readonly answered: readonly string[];
    readonly problems: readonly string[];
    readonly taken: number;
    // How many envelopes and husks each holder gave this read, by its door address.
    readonly took: ReadonlyMap<string, number>;
}

interface Reading {
    readonly deps: ReadDeps;
    readonly author: string;
    readonly state: KeySetState;
    readonly holder: Holder;
    readonly signal: AbortSignal;
    readonly problems: string[];
    budget: number;
}

const intersect = (left: RangesIn, right: RangesIn): Range[] =>
    left.flatMap(([start, end]) => right.flatMap(([from, to]): Range[] => (Math.max(start, from) <= Math.min(end, to) ? [[Math.max(start, from), Math.min(end, to)]] : [])));

// Ranges cut into pages a holder serves at once, one page at a time: what a holder claims may run to any count, so
// nothing is laid out ahead of the read.
function* pagesOf(ranges: RangesIn): Generator<Range> {
    for (const [start, end] of ranges) {
        for (let from = start; from <= end; from += ENVELOPES_PAGE_MAX) {
            yield [from, Math.min(end, from + ENVELOPES_PAGE_MAX - 1)];
        }
    }
}

// One served item, kept when it verifies and is what was asked for.
const take = (reading: Reading, key: string, page: Range, served: ServedEnvelope): boolean => {
    const { deps, author, holder } = reading;
    const { head } = served;
    if (head.author !== author || head.signer !== key || laneOf(head) !== `public` || head.n < page[0] || head.n > page[1]) {
        return false;
    }
    const checked = checkServed(served, reading.state, suiteVerify);
    if (!checked.ok) {
        reading.problems.push(`${holder.url} served count ${head.n} of ${key}, which does not verify: ${checked.reason}`);
        return false;
    }
    const meta = { via: holder.url, receivedAt: deps.now() };
    if (checked.value.kind === `husk`) {
        deps.node.acceptHusk(checked.value, meta);
    } else {
        deps.node.accept(checked.value, meta);
    }
    return true;
};

// The envelopes of one key's counts in a range, as the holder serves them: how many it took.
const readPage = async (reading: Reading, key: string, page: Range): Promise<number> => {
    const answer = await readDoor(reading.deps.net, reading.holder, `envelopes`, { author: reading.author, key, from: page[0], to: page[1] }, EnvelopesPageSchema, reading.signal);
    if (!answer.ok) {
        reading.problems.push(answer.reason);
        return 0;
    }
    let taken = 0;
    for (const served of answer.value.envelopes) {
        if (reading.budget <= 0) {
            return taken;
        }
        if (take(reading, key, page, served)) {
            reading.budget -= 1;
            taken += 1;
        }
    }
    return taken;
};

const readKey = async (reading: Reading, head: KeyHead): Promise<void> => {
    const { node } = reading.deps;
    const before = rangesOf(node.heldCounts(reading.author, head.key));
    for (const page of pagesOf(intersect(gapsOf(before, head.max), head.held))) {
        if (reading.budget <= 0) {
            return;
        }
        // Every count of the page is one the holder says it holds: a page it backs with nothing ends its claim on this key.
        if ((await readPage(reading, head.key, page)) === 0) {
            reading.problems.push(`${reading.holder.url} claims counts ${page[0]} to ${page[1]} of ${head.key} and served none of them`);
            break;
        }
    }
    // Counts held before this read and claimed by the holder too: asked again, one by one.
    for (const count of spotCheck({ held: intersect(before, head.held) }, SPOT_CHECKS_PER_KEY)) {
        await readPage(reading, head.key, [count, count]);
    }
};

// `known` holds heads a holder's door already answered this read (client/rank.ts), so it is not asked again.
export const readHolders = async (deps: ReadDeps, author: string, state: KeySetState, holders: readonly Holder[], signal: AbortSignal, known: ReadonlyMap<string, AuthorHeads> = new Map()): Promise<HoldersRead> => {
    const answered: string[] = [];
    const problems: string[] = [];
    const took = new Map<string, number>();
    let budget = ENVELOPES_PER_READ;
    for (const holder of holders) {
        const given = known.get(holder.url);
        const heads = given === undefined ? await readDoor(deps.net, holder, `heads`, { authors: author }, HeadsAnswerSchema, signal) : { ok: true as const, value: { heads: [given] } };
        if (!heads.ok) {
            problems.push(heads.reason);
            continue;
        }
        answered.push(holder.url);
        const reading: Reading = { deps, author, state, holder, signal, problems, budget };
        // Heads cut to the key set: a key it never brought in, or counts above the bound a key left with, are asked for nothing.
        const keys = clipHeads({ author, keys: heads.value.heads.find((each) => each.author === author)?.keys ?? [] }, state).keys;
        for (const head of keys) {
            await readKey(reading, head);
        }
        took.set(holder.url, budget - reading.budget);
        budget = reading.budget;
    }
    return { answered, problems, taken: ENVELOPES_PER_READ - budget, took };
};
