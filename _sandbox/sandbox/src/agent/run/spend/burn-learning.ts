/* HOW A RATE IS LEARNED FROM WHAT THE METER SAW AND WHAT THE READINGS SAID, with no I/O.

   Two figures, each a running average so one odd interval moves it only part of the way:
   - what one point of an account's window costs, in the meter's unit (burn-weight.ts): the tokens metered on the
     account between two readings over the points its window moved. Readings come in whole percents, so an interval is
     taken only once the window moved MIN_POINTS or more, its first reading the anchor until then. A reset (the window
     reopened, or fell back) re-anchors. Use from outside this sandbox (the owner's own Claude Code, another sandbox on
     the account) moves the window without moving the meter, and so reads as a cheaper point: the account's figure
     then says how fast the window really moves per token this sandbox spends, which is what a projection needs.
   - what a model spends an hour, and for how long a child's turn on it runs: from each turn that ran long enough to be
     a pace rather than a burst. */

// Points a window must move before the interval is read: whole-percent readings make one point a 100% error.
export const MIN_POINTS = 4;
// How much of the way one new sample moves the average.
const EWMA_ALPHA = 0.3;
// Once an average has this many samples, one sample beyond this factor of it is clamped: a window moved by somebody else
// while this sandbox was idle would otherwise read as a point costing nearly nothing.
const SETTLED_SAMPLES = 3;
const OUTLIER_FACTOR = 3;
// Two resets this close are the same window's.
const SAME_RESET_S = 10 * 60;

export interface Average {
    readonly value: number;
    readonly samples: number;
    readonly at: number;
}

/** The average with one more sample in it. */
export const averaged = (before: Average | undefined, sample: number, at: number): Average => {
    if (before === undefined || before.samples === 0) {
        return { value: sample, samples: 1, at };
    }
    const kept = before.samples >= SETTLED_SAMPLES ? Math.min(before.value * OUTLIER_FACTOR, Math.max(before.value / OUTLIER_FACTOR, sample)) : sample;
    return { value: before.value * (1 - EWMA_ALPHA) + kept * EWMA_ALPHA, samples: before.samples + 1, at };
};

/** Where a window stood when an interval opened. */
export interface Anchor {
    readonly utilization: number;
    readonly resetsAt?: number | undefined;
    readonly at: number;
}

/** One window as one reading has it. */
export interface WindowPoint {
    readonly utilization: number;
    readonly resetsAt?: number | undefined;
    readonly at: number;
}

const sameWindow = (anchor: Anchor, point: WindowPoint): boolean =>
    anchor.resetsAt === undefined || point.resetsAt === undefined || Math.abs(anchor.resetsAt - point.resetsAt) <= SAME_RESET_S;

/** One reading's step: the anchor the next interval opens from, and the interval's tokens per point where it closed one. */
export interface AnchorStep {
    readonly anchor: Anchor;
    readonly tokensPerPoint?: number;
}

/**
 * Moves a window's anchor on by one reading: the interval's tokens per point once it moved far enough, and the anchor the
 * next interval opens from. `metered` answers what was spent on the account in [from, to), or undefined where the meter
 * does not reach that far back.
 */
export const stepAnchor = (
    anchor: Anchor | undefined,
    point: WindowPoint,
    metered: (from: number, to: number) => number | undefined,
): AnchorStep => {
    const fresh: Anchor = { utilization: point.utilization, resetsAt: point.resetsAt, at: point.at };
    if (anchor === undefined || point.at <= anchor.at || !sameWindow(anchor, point) || point.utilization < anchor.utilization) {
        return { anchor: fresh };
    }
    const moved = point.utilization - anchor.utilization;
    if (moved < MIN_POINTS) {
        return { anchor };
    }
    const spent = metered(anchor.at, point.at);
    // Nothing metered while the window moved: somebody else spent it, and there is no ratio to learn from that.
    return spent === undefined || spent <= 0 ? { anchor: fresh } : { anchor: fresh, tokensPerPoint: spent / moved };
};

/* A ROUTED PROVIDER'S POOL: its gateway places each request on whichever account it picks, so no turn is filed under an
   account and the per-account interval above never meters anything (2026-12-14: Kimi, Gemini and Codex had learned
   nothing in two months, so every child on them was priced at the Claude-calibrated prior, which read a point of
   Kimi's five-hour window as several times cheaper than the four K3 children that emptied it in ten minutes spent). The
   pool is learned as the planner judges it, one figure for all of its accounts (budget-planner.ts pooled): the
   provider's whole metered spend over the points every account's window moved. */

/** One account of a pool where the open interval has it: where its window stood then, and where its latest reading has it. */
export interface PoolAccount {
    readonly base: number;
    readonly latest: number;
    readonly resetsAt?: number | undefined;
}

/** A pool's open interval for one window kind: when it opened, and each account's points since. */
export interface PoolAnchor {
    readonly at: number;
    readonly accounts: Readonly<Record<string, PoolAccount>>;
}

// Every account starts the next interval where its latest reading left it.
const rebased = (anchor: PoolAnchor, at: number): PoolAnchor => ({
    at,
    accounts: Object.fromEntries(Object.entries(anchor.accounts).map(([id, kept]) => [id, { ...kept, base: kept.latest }])),
});

/** One reading's step of a pool: the interval the next reading steps from, and its tokens per point where it closed one. */
export interface PoolStep {
    readonly pool: PoolAnchor;
    readonly tokensPerPoint?: number;
}

/**
 * Moves a pool's interval on by one account's reading of one window: the interval's tokens per point once the pool's
 * accounts moved MIN_POINTS between them, and the interval the next reading steps from. An account first seen joins from
 * this reading; one whose window reopened re-anchors the pool, since what it spent before the reset is not on file.
 * `metered` answers what the provider spent in [from, to), or undefined where the meter does not reach that far back.
 */
export const stepPool = (pool: PoolAnchor | undefined, account: string, point: WindowPoint, metered: (from: number, to: number) => number | undefined): PoolStep => {
    const own: PoolAccount = { base: point.utilization, latest: point.utilization, resetsAt: point.resetsAt };
    if (pool === undefined || point.at <= pool.at) {
        return { pool: { at: point.at, accounts: { ...pool?.accounts, [account]: own } } };
    }
    const kept = pool.accounts[account];
    if (kept === undefined) {
        return { pool: { at: pool.at, accounts: { ...pool.accounts, [account]: own } } };
    }
    if (!sameWindow({ utilization: kept.latest, resetsAt: kept.resetsAt, at: pool.at }, point) || point.utilization < kept.latest) {
        return { pool: rebased({ at: pool.at, accounts: { ...pool.accounts, [account]: own } }, point.at) };
    }
    const moved: PoolAnchor = { at: pool.at, accounts: { ...pool.accounts, [account]: { ...kept, latest: point.utilization, resetsAt: point.resetsAt ?? kept.resetsAt } } };
    const points = Object.values(moved.accounts).reduce((sum, one) => sum + Math.max(0, one.latest - one.base), 0);
    if (points < MIN_POINTS) {
        return { pool: moved };
    }
    const spent = metered(pool.at, point.at);
    // Nothing metered while the pool moved: somebody else spent it, and there is no ratio to learn from that.
    return spent === undefined || spent <= 0 ? { pool: rebased(moved, point.at) } : { pool: rebased(moved, point.at), tokensPerPoint: spent / points };
};

// A turn shorter than this is a burst (its opening cache write, one answer), not the pace a model keeps.
export const MIN_PACE_MS = 10 * 60_000;
