import {
    type AuthorHeads,
    type CheckedEnvelope,
    checkEnvelope,
    checkEnvelopeErasures,
    checkErased,
    clipHeads,
    ENVELOPES_PAGE_MAX,
    EnvelopesPageSchema,
    type Erased,
    gapsOf,
    HeadsAnswerSchema,
    type KeyHead,
    type KeyLogState,
    laneOf,
    type Range,
    type RangesIn,
    rangesOf,
    type ServedEnvelope,
    spotCheck,
} from "@intentic/network-protocol";
import { type Holder, readDoor } from "../authors.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import { suiteVerify } from "../suite-verify.js";

/* ONE AUTHOR READ FROM ITS HOLDERS, in the order given (its own node, its shelters, then any other): from each, its heads
   for the author, cut to the key log; then, per device key, the counts this node lacks among those the holder says it
   holds, page by page, every envelope checked against the key log before it is kept (and every stub against the
   envelope that erased it, fetched by id when it is not held). A later holder fills what an earlier one did not serve.
   A few counts this node already holds are asked again of each holder (a spot check): another envelope at a count held
   is a duplicate, kept beside the first so the key shows flagged. Nothing here holds the source: what does not verify is
   left out and said. */

const ENVELOPES_PER_READ = 2000;
const SPOT_CHECKS_PER_KEY = 4;

export interface ReadDeps {
    readonly node: NodeStore;
    readonly net: Pick<NodeNet, `get`>;
    readonly now: () => number;
}

export interface HoldersRead {
    // The holders that answered, in the order asked.
    readonly answered: readonly string[];
    readonly problems: readonly string[];
    readonly taken: number;
    // How many envelopes and stubs each holder gave this read, by its door address.
    readonly took: ReadonlyMap<string, number>;
}

interface Reading {
    readonly deps: ReadDeps;
    readonly author: string;
    readonly state: KeyLogState;
    readonly holder: Holder;
    readonly signal: AbortSignal;
    readonly problems: string[];
    budget: number;
}

const intersect = (left: RangesIn, right: RangesIn): Range[] =>
    left.flatMap(([start, end]) => right.flatMap(([from, to]): Range[] => (Math.max(start, from) <= Math.min(end, to) ? [[Math.max(start, from), Math.min(end, to)]] : [])));

// Ranges cut into pages a holder serves at once.
const pagesOf = (ranges: RangesIn): Range[] =>
    ranges.flatMap(([start, end]) => {
        const pages: Range[] = [];
        for (let from = start; from <= end; from += ENVELOPES_PAGE_MAX) {
            pages.push([from, Math.min(end, from + ENVELOPES_PAGE_MAX - 1)]);
        }
        return pages;
    });

// The eraser a stub names, as this node holds it (verified when it was kept) or as the holder serves it, checked now.
const eraserOf = async (reading: Reading, stub: Erased): Promise<CheckedEnvelope | undefined> => {
    const held = reading.deps.node.held(stub.by);
    if (held?.envelope !== undefined) {
        return { id: held.id, envelope: held.envelope, lane: held.lane };
    }
    const page = await readDoor(reading.deps.net, reading.holder, `envelopes/ids`, { ids: stub.by }, EnvelopesPageSchema, reading.signal);
    const served = page.ok ? page.value.envelopes.find((each) => `head` in each) : undefined;
    if (served === undefined || !(`head` in served)) {
        return undefined;
    }
    const checked = checkEnvelope(served, reading.state, suiteVerify);
    return checked.ok ? checked.value : undefined;
};

// One served item, kept when it verifies and is what was asked for.
const take = async (reading: Reading, key: string, page: Range, served: ServedEnvelope): Promise<boolean> => {
    const { deps, author, holder } = reading;
    if (!(`head` in served)) {
        if (served.erased.author !== author || served.erased.signer !== key || served.erased.n < page[0] || served.erased.n > page[1]) {
            return false;
        }
        const eraser = await eraserOf(reading, served);
        const explained = eraser === undefined ? undefined : checkErased(served, eraser);
        if (eraser === undefined || explained?.ok !== true) {
            reading.problems.push(`${holder.url} served count ${served.erased.n} of ${key} as erased, by an envelope that does not explain it`);
            return false;
        }
        deps.node.accept(eraser, { via: holder.url, receivedAt: deps.now() });
        deps.node.acceptStub(served);
        return true;
    }
    const { head } = served;
    if (head.author !== author || head.signer !== key || laneOf(head) !== `public` || head.n < page[0] || head.n > page[1]) {
        return false;
    }
    const checked = checkEnvelope(served, reading.state, suiteVerify);
    const erasable = checked.ok ? checkEnvelopeErasures(served, (erasure) => deps.node.served(author, erasure.signer, laneOf(erasure), erasure.n, erasure.n).flatMap((each) => (`head` in each ? [each] : []))) : checked;
    if (!checked.ok || !erasable.ok) {
        reading.problems.push(`${holder.url} served count ${head.n} of ${key}, which does not verify: ${checked.ok ? (erasable.ok ? `` : erasable.reason) : checked.reason}`);
        return false;
    }
    deps.node.accept(checked.value, { via: holder.url, receivedAt: deps.now() });
    return true;
};

// The envelopes of one key's counts in a range, as the holder serves them.
const readPage = async (reading: Reading, key: string, page: Range): Promise<void> => {
    const answer = await readDoor(reading.deps.net, reading.holder, `envelopes`, { author: reading.author, key, from: page[0], to: page[1] }, EnvelopesPageSchema, reading.signal);
    if (!answer.ok) {
        reading.problems.push(answer.reason);
        return;
    }
    for (const served of answer.value.envelopes) {
        if (reading.budget <= 0) {
            return;
        }
        if (await take(reading, key, page, served)) {
            reading.budget -= 1;
        }
    }
};

const readKey = async (reading: Reading, head: KeyHead): Promise<void> => {
    const { node } = reading.deps;
    const before = rangesOf(node.heldCounts(reading.author, head.key));
    for (const page of pagesOf(intersect(gapsOf(before, head.max), head.held))) {
        if (reading.budget <= 0) {
            return;
        }
        await readPage(reading, head.key, page);
    }
    // Counts held before this read and claimed by the holder too: asked again, one by one.
    for (const count of spotCheck({ held: intersect(before, head.held) }, SPOT_CHECKS_PER_KEY)) {
        await readPage(reading, head.key, [count, count]);
    }
};

// `known` holds heads a holder's door already answered this read (client/rank.ts), so it is not asked again.
export const readHolders = async (deps: ReadDeps, author: string, state: KeyLogState, holders: readonly Holder[], signal: AbortSignal, known: ReadonlyMap<string, AuthorHeads> = new Map()): Promise<HoldersRead> => {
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
        // Heads cut to the key log: a key it never added, or counts above the bound a key left with, are asked for nothing.
        const keys = clipHeads({ author, keys: heads.value.heads.find((each) => each.author === author)?.keys ?? [] }, state).keys;
        for (const head of keys) {
            await readKey(reading, head);
        }
        took.set(holder.url, budget - reading.budget);
        budget = reading.budget;
    }
    return { answered, problems, taken: ENVELOPES_PER_READ - budget, took };
};
