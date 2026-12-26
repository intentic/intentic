import { leanNow } from "../../workbench/window/lean";

// Collects wish lists from the surfaces that know their own data (board, review, rail) into one plan;
// the loader itself knows none of it. A wish isn't a request: `have` answers from cache, so a satisfied
// wish costs nothing. Bands are the only priority mechanism — four named positions, not an arbitrary number.

// Where a wish sits relative to the user's screen. `rail` is what the sections behind the rail's icons read as they open.
// Within a band, order follows registration, then each source's own return order (its render order).
export type WarmBand = "now" | "near" | "work" | "rail";

// THE RAIL COMES RIGHT AFTER WHAT IS ON SCREEN (2026-12-26). It was last, behind a transcript and a diff for up to forty
// cards and every row of the review: with a chat streaming, the first section's read came after 14 minutes and the last
// after 18, so every section was opened cold. It is two dozen short answers, each opening a whole section; the cards it
// now goes before are hundreds, each opening one.
const BAND_ORDER: readonly WarmBand[] = [`now`, `rail`, `near`, `work`];
// Where the read-ahead is lean only the first few wishes are kept, and a phone's next tap is a card, not a section.
const LEAN_BAND_ORDER: readonly WarmBand[] = [`now`, `near`, `work`, `rail`];

export interface WarmTask {
    // Dedupe key across sources; a stringified query key is already the app's cache identity.
    readonly key: string;
    readonly band: WarmBand;
    // True when already in hand, answered from the cache alone; no network touched.
    readonly have: () => boolean;
    // True while the cache holds an entry for it at all, fresh or invalidated; false once collected. Lets the loader
    // leave alone a wish it filled whose entry the cache let go of to save memory. Left out, taken as always there.
    readonly cached?: () => boolean;
    // Resolves once in hand, rejects if it could not be; nothing here retries.
    readonly read: () => Promise<unknown>;
}

export type WarmSource = () => readonly WarmTask[];

// Ceiling on the whole plan, not per source; the tail past it is simply left cold.
export const PLAN_LIMIT = 400;

// The ceiling where the read-ahead is lean (workbench/window/lean.ts): the few nearest wishes.
const LEAN_PLAN_LIMIT = 24;

const sources = new Set<WarmSource>();

/** Registers a wish list. */
export const registerWarmSource = (source: WarmSource): (() => void) => {
    sources.add(source);
    return () => void sources.delete(source);
};

// Forgets every contributor; used by tests and the sandbox switch, so no source outlives the workspace it describes.
export const clearWarmSources = (): void => sources.clear();

// Assembled fresh every beat rather than cached behind reactivity: what's worth warming depends on live
// fetch and invalidation state no dependency graph covers, and sources are computed-backed, so re-asking is cheap.
export const warmPlan = (lean: () => boolean = leanNow): readonly WarmTask[] => {
    const byKey = new Map<string, WarmTask>();
    for (const source of sources) {
        // A source that throws contributes nothing this beat; it must not stop the others.
        let wishes: readonly WarmTask[] = [];
        try {
            wishes = source();
        } catch {
            continue;
        }
        for (const wish of wishes) {
            // First declaration wins; sources walk in registration order, so the closer surface's claim sticks.
            if (!byKey.has(wish.key)) {
                byKey.set(wish.key, wish);
            }
        }
    }
    const sparing = lean();
    const order = sparing ? LEAN_BAND_ORDER : BAND_ORDER;
    const plan = [...byKey.values()].sort((left, right) => order.indexOf(left.band) - order.indexOf(right.band));
    const limit = sparing ? LEAN_PLAN_LIMIT : PLAN_LIMIT;
    return plan.length > limit ? plan.slice(0, limit) : plan;
};
