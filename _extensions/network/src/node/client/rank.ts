import { type AuthorHeads, clipHeads, coverageOf, HeadsAnswerSchema, type KeyHead, type KeySetState, rankHolders, type Weight } from "@intentic/network-protocol";
import type { HolderView } from "../../wire.js";
import { type Holder, readDoor } from "../authors.js";
import { type Candidate, type RankDeps, spotCheckClaim } from "./holders.js";

/* THE ORDER A READ GOES IN (holders.ts says why): every candidate's claim of the author weighed, the registries' signed
   claims spot-checked, and the candidates ranked by coverage against what is known, those that failed a spot check at
   this reader (now or before) last. What is known is only what some holder has shown: a key's highest count counts once
   this node holds the envelope (or husk) at it, verified, the counts a spot check fetched included (the protocol SPEC.md,
   "Trust a max only once shown"). A claimed max is a number anyone can write, so no holder's claim raises it, and a
   holder is measured against the shown max or the counts it says it holds, never a higher max it merely names.
   Coverage counts every envelope as one unless a `weight` is given (heads.ts Weight: what a range of counts is worth,
   the same for every holder); nothing passes one yet. What the heads doors answered is handed on, so the read does not
   ask them again. */

const SPOT_CHECKED_HOLDERS = 3;

export interface Ranked {
    // The holders to read, best first.
    readonly order: readonly Holder[];
    // The heads each holder's door answered here, by its door address.
    readonly heads: ReadonlyMap<string, AuthorHeads>;
    // Each candidate as the view shows it, before the read says which answered and which it used.
    readonly views: readonly HolderView[];
}

const EMPTY = (author: string): AuthorHeads => ({ author, keys: [] });

// A claim with each key's max cut to what was shown of that key, or to the last count the claim says it holds when that
// is higher: the counts it holds stay, a max it only names goes.
export const shownOnly = (claim: AuthorHeads, shown: AuthorHeads): AuthorHeads => {
    const maxima = new Map(shown.keys.map((head) => [head.key, head.max]));
    return {
        author: claim.author,
        keys: claim.keys.map((head): KeyHead => ({ ...head, max: Math.min(head.max, Math.max(maxima.get(head.key) ?? 0, head.held.at(-1)?.[1] ?? 0)) })),
    };
};

// What each candidate claims of the author, cut to the key set: its signed catalog entry, or its heads door.
const claimsOf = async (deps: RankDeps, author: string, state: KeySetState, candidates: readonly Candidate[], signal: AbortSignal) => {
    const claims = new Map<string, AuthorHeads>();
    const heads = new Map<string, AuthorHeads>();
    for (const candidate of candidates) {
        if (candidate.claimed !== undefined) {
            claims.set(candidate.holder.url, clipHeads(candidate.claimed, state));
            continue;
        }
        const answer = await readDoor(deps.net, candidate.holder, `heads`, { authors: author }, HeadsAnswerSchema, signal);
        const found = answer.ok ? (answer.value.heads.find((each) => each.author === author) ?? EMPTY(author)) : undefined;
        if (found !== undefined) {
            heads.set(candidate.holder.url, found);
            claims.set(candidate.holder.url, clipHeads(found, state));
        }
    }
    return { claims, heads };
};

export const rankForRead = async (deps: RankDeps, author: string, state: KeySetState, candidates: readonly Candidate[], signal: AbortSignal, weight?: Weight): Promise<Ranked> => {
    const { claims, heads } = await claimsOf(deps, author, state, candidates, signal);
    const checked = new Map<string, readonly number[]>();
    for (const candidate of candidates.filter((each) => each.claimed !== undefined).slice(0, SPOT_CHECKED_HOLDERS)) {
        const claim = claims.get(candidate.holder.url) ?? EMPTY(author);
        const result = await spotCheckClaim(deps, candidate.holder, state, claim, signal);
        deps.roles.recordCheck({ url: candidate.holder.url, author, checkedAt: deps.now(), asked: result.asked, missed: result.missed });
        checked.set(candidate.holder.url, result.missed);
    }
    const failed = deps.roles.failed();
    // Read after the spot checks, which keep every envelope they fetched that verified.
    const shown = clipHeads(deps.node.heads(author), state);
    const known = [shown];
    const claimOf = (url: string): AuthorHeads => shownOnly(claims.get(url) ?? EMPTY(author), shown);
    const ranked = rankHolders(
        candidates.map((candidate) => ({ holder: candidate.holder.url, heads: [claimOf(candidate.holder.url)], candidate })),
        known,
        [author],
        weight,
    );
    // Failed holders last, then those that did not answer; the rest by coverage as ranked.
    const tier = (url: string): number => (failed.has(url) ? 2 : claims.has(url) ? 0 : 1);
    const order = ranked.toSorted((a, b) => tier(a.holder) - tier(b.holder));
    const views = order.map(({ candidate, holder }): HolderView => {
        const coverage = coverageOf([claimOf(holder)], known, [author], weight);
        const missed = checked.get(holder);
        const view: HolderView = { url: holder, role: candidate.role, held: coverage.held, known: coverage.known, answered: claims.has(holder), used: false };
        const withVia = candidate.via === undefined ? view : { ...view, via: candidate.via };
        if (missed !== undefined) {
            return { ...withVia, check: missed.length === 0 ? `passed` : `failed`, missed: [...missed] };
        }
        return failed.has(holder) ? { ...withVia, check: `failed` } : withVia;
    });
    return { order: order.map(({ candidate }) => candidate.holder), heads, views };
};
