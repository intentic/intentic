import {
    type AuthorHeads,
    CatalogAnswerSchema,
    type CatalogPage,
    checkCatalogPage,
    checkEnvelope,
    checkErased,
    EnvelopesPageSchema,
    fail,
    GuideSearchAnswerSchema,
    type KeyHead,
    type KeyLogState,
    KeysAnswerSchema,
    missedCounts,
    type ServedEnvelope,
    type SignedCatalogPage,
    sizeOf,
    spotCheck,
    sheltersOf,
    type Verdict,
} from "@intentic/network-protocol";
import type { HolderView } from "../../wire.js";
import { type Holder, holderAt, holderOfUrl, PERSON_KEY, readDoor } from "../authors.js";
import { heldKeyLog } from "../key-logs.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import type { GuidePage, RoleStore } from "../roles/role-store.js";
import { suiteVerify } from "../suite-verify.js";

/* WHERE A READER READS AN AUTHOR, AND IN WHAT ORDER. The candidates are the author's own nodes (locators proven here),
   the shelters its `Person/self` lists, any holder the caller adds, and the registries the guides name. A guide's answer
   is trusted for nothing: each page it hands over is checked against the key log of the registry that signed it, read
   from that registry itself. Then:
   - every candidate's claim is weighed: a registry's by its signed catalog entry, any other's by the heads its door
     answers, cut to the author's key log;
   - a few counts each registry claims are asked of it (some drawn at random, and always the highest it claims, where an
     inflated claim sits) and checked; a count it cannot back with an envelope or an explained stub is a failed spot
     check, kept here (node3_checks), and a holder that failed one ranks last at this reader from then on, its claims left
     out of what is known;
   - candidates are ranked by coverage of the author against the merged heads (heads.ts rankHolders), failed ones last.
   The read then goes down that order, each holder filling the gaps the ones before it left (follow/read.ts). */

const GUIDE_ANSWER_LIMIT = 20;
const FOUND_KEPT_MS = 10 * 60_000;
const SPOT_CHECKED_KEYS = 2;
const SPOT_COUNTS_PER_KEY = 2;

export interface Candidate {
    readonly holder: Holder;
    readonly role: HolderView[`role`];
    // The guide that named it.
    readonly via?: string | undefined;
    // What its signed catalog says it holds of the author.
    readonly claimed?: AuthorHeads | undefined;
}

export interface Found {
    readonly candidates: readonly Candidate[];
    readonly problems: readonly string[];
}

export interface FinderDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly net: Pick<NodeNet, `get`>;
    // The guides this reader asks, as door addresses.
    readonly guides: () => Promise<readonly string[]>;
    // This sandbox's own guide index, when it is a guide: pages it verified when it read them.
    readonly ownGuide?: ((author: string) => readonly GuidePage[]) | undefined;
    readonly now: () => number;
}

// A catalog page checked against the key log of the holder that signed it, read from that holder. A page someone else
// handed on (a guide) must also be by the holder that answers at its address, as that holder's own catalog says there:
// otherwise one holder could sign a page naming another's address, and its false claims would fail that one's spot
// checks. `readThere` is a page read from its own address already.
export const checkPageAt = async (deps: Pick<FinderDeps, `node` | `net`>, page: SignedCatalogPage, signal: AbortSignal, readThere = false): Promise<Verdict<CatalogPage>> => {
    const holder = holderOfUrl(page.catalog.url);
    if (holder === undefined) {
        return fail(`it names no https address for its doors`);
    }
    const keys = await readDoor(deps.net, holder, `keys`, { author: page.catalog.holder }, KeysAnswerSchema, signal);
    if (!keys.ok) {
        return fail(`its holder's key log could not be read there: ${keys.reason}`);
    }
    const log = heldKeyLog(deps.node, page.catalog.holder, keys.value.statements);
    if (!log.ok) {
        return fail(`its holder's key log does not verify: ${log.reason}`);
    }
    const checked = checkCatalogPage(page, log.value.state, suiteVerify);
    if (!checked.ok || readThere) {
        return checked;
    }
    const own = await readDoor(deps.net, holder, `catalog`, {}, CatalogAnswerSchema, signal);
    const there = own.ok ? own.value.page : undefined;
    return there !== undefined && there.catalog.holder === page.catalog.holder && there.catalog.url === page.catalog.url && checkCatalogPage(there, log.value.state, suiteVerify).ok
        ? checked
        : fail(`the holder answering at ${page.catalog.url} is not ${page.catalog.holder}, which signed the page`);
};

// The registry a checked page stands for, as a candidate for one author.
const candidateOf = (page: CatalogPage, author: string, via: string): Candidate | undefined => {
    const holder = holderOfUrl(page.url);
    const entry = page.authors.find((each) => each.author === author);
    if (holder === undefined || entry === undefined) {
        return undefined;
    }
    return { holder, role: entry.shelter === true ? `shelter` : `registry`, via, claimed: { author, keys: entry.keys } };
};

interface Named {
    readonly page: SignedCatalogPage;
    readonly via: string;
    // Checked already: a page this sandbox's own guide verified when it read it.
    readonly checked: boolean;
}

// The pages the guides hand over for an author, and the guides that could not be asked.
const askGuides = async (deps: FinderDeps, author: string, signal: AbortSignal): Promise<{ readonly named: Named[]; readonly problems: string[] }> => {
    const named: Named[] = (deps.ownGuide?.(author) ?? []).map((each) => ({ page: each.page, via: `this sandbox`, checked: true }));
    const problems: string[] = [];
    for (const url of await deps.guides()) {
        const guide = holderOfUrl(url);
        if (guide === undefined) {
            problems.push(`${url} is no door address`);
            continue;
        }
        const answer = await readDoor(deps.net, guide, `guide/search`, { author, limit: GUIDE_ANSWER_LIMIT }, GuideSearchAnswerSchema, signal);
        if (answer.ok) {
            named.push(...answer.value.pages.map((page) => ({ page, via: url, checked: false })));
        } else {
            problems.push(answer.reason);
        }
    }
    return { named, problems };
};

// What the guides say holds an author: every page checked against its own registry; what does not check out is named.
export const createFinder = (deps: FinderDeps) => {
    const kept = new Map<string, { readonly at: number; readonly found: Found }>();

    const ask = async (author: string, signal: AbortSignal): Promise<Found> => {
        const { named, problems } = await askGuides(deps, author, signal);
        const candidates = new Map<string, Candidate>();
        for (const { page, via, checked } of named.filter((each, at) => named.findIndex((other) => other.page.catalog.url === each.page.catalog.url) === at)) {
            const verdict = checked ? { ok: true as const, value: page.catalog } : await checkPageAt(deps, page, signal);
            if (!verdict.ok) {
                problems.push(`${via} named ${page.catalog.url}, whose catalog does not check out against its own key log: ${verdict.reason}`);
                continue;
            }
            const candidate = candidateOf(verdict.value, author, via);
            if (candidate !== undefined) {
                candidates.set(page.catalog.url, candidate);
            }
        }
        return { candidates: [...candidates.values()], problems };
    };

    return async (author: string, signal: AbortSignal): Promise<Found> => {
        const before = kept.get(author);
        if (before !== undefined && deps.now() - before.at < FOUND_KEPT_MS) {
            return before.found;
        }
        const found = await ask(author, signal);
        kept.set(author, { at: deps.now(), found });
        return found;
    };
};

export type Finder = ReturnType<typeof createFinder>;

// The candidates a reader knows of without asking a guide: the author's own nodes, its shelters, and any extra given.
export const knownCandidates = (node: NodeStore, author: string, extra: readonly Holder[] = []): Candidate[] => {
    const person = node.currentRecord(author, PERSON_KEY);
    const shelters = person === undefined ? [] : sheltersOf(person.record).flatMap((url) => holderOfUrl(url) ?? []);
    return [
        ...node.locators(author).map((host): Candidate => ({ holder: holderAt(host), role: `own` })),
        ...shelters.map((holder): Candidate => ({ holder, role: `shelter` })),
        ...extra.map((holder): Candidate => ({ holder, role: `other` })),
    ];
};

// Candidates as one list, each holder once: the first way it was found wins, but a signed claim is kept.
export const mergeCandidates = (...lists: readonly (readonly Candidate[])[]): Candidate[] => {
    const merged = new Map<string, Candidate>();
    for (const candidate of lists.flat()) {
        const before = merged.get(candidate.holder.url);
        merged.set(candidate.holder.url, before === undefined ? candidate : { ...before, via: before.via ?? candidate.via, claimed: before.claimed ?? candidate.claimed });
    }
    return [...merged.values()];
};

export interface RankDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly net: Pick<NodeNet, `get`>;
    readonly now: () => number;
}

// One served item, when it backs a count asked of a key: an envelope that verifies at that count, or a stub whose eraser
// (held here or served by the holder) names that slot.
const backs = async (deps: RankDeps, holder: Holder, state: KeyLogState, key: string, count: number, served: ServedEnvelope, signal: AbortSignal): Promise<boolean> => {
    if (`head` in served) {
        const checked = served.head.signer === key && served.head.n === count ? checkEnvelope(served, state, suiteVerify) : undefined;
        if (checked?.ok === true) {
            deps.node.accept(checked.value, { via: holder.url, receivedAt: deps.now() });
        }
        return checked?.ok === true;
    }
    if (served.erased.signer !== key || served.erased.n !== count) {
        return false;
    }
    const held = deps.node.held(served.by)?.envelope;
    const fetched = held === undefined ? await readDoor(deps.net, holder, `envelopes/ids`, { ids: served.by }, EnvelopesPageSchema, signal) : undefined;
    const eraser = held ?? (fetched?.ok === true ? fetched.value.envelopes.find((each) => `head` in each) : undefined);
    const checked = eraser === undefined || !(`head` in eraser) ? undefined : checkEnvelope(eraser, state, suiteVerify);
    return checked?.ok === true && checkErased(served, checked.value).ok;
};

const lastHeld = (head: KeyHead): number | undefined => head.held.at(-1)?.[1];

// A spot check of what a holder claims of an author: counts it says it holds, asked of it and checked.
export const spotCheckClaim = async (deps: RankDeps, holder: Holder, state: KeyLogState, claim: AuthorHeads, signal: AbortSignal): Promise<{ readonly asked: number; readonly missed: readonly number[] }> => {
    const keys = claim.keys.toSorted((a, b) => sizeOf(b.held) - sizeOf(a.held)).slice(0, SPOT_CHECKED_KEYS);
    let asked = 0;
    const missed: number[] = [];
    for (const head of keys) {
        const last = lastHeld(head);
        const counts = [...new Set([...spotCheck(head, SPOT_COUNTS_PER_KEY), ...(last === undefined ? [] : [last])])];
        const backed: { n: number }[] = [];
        for (const count of counts) {
            const page = await readDoor(deps.net, holder, `envelopes`, { author: claim.author, key: head.key, from: count, to: count }, EnvelopesPageSchema, signal);
            for (const served of page.ok ? page.value.envelopes : []) {
                if (await backs(deps, holder, state, head.key, count, served, signal)) {
                    backed.push({ n: count });
                }
            }
        }
        asked += counts.length;
        missed.push(...missedCounts(counts, backed));
    }
    return { asked, missed };
};
