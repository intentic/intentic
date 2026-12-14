import { averaged, MIN_POINTS, stepAnchor, stepPool } from "./burn-learning.js";

/* radarsu's five-hour window went from 16% to 100% between 15:37 and 16:39 on 2026-10-20 under about 92M meter units:
   1.10M a point. What a projection reads is that ratio, learned an interval at a time. */

const RESET = 1_792_522_800;
const at = (minute: number): number => Date.parse("2026-10-20T15:37:00Z") + minute * 60_000;

describe("learning what one point of a window costs", () => {
    it("holds its anchor until the window moved far enough for whole percents to mean something", () => {
        const first = stepAnchor(undefined, { utilization: 16, resetsAt: RESET, at: at(0) }, () => 1);
        const small = stepAnchor(first.anchor, { utilization: 16 + MIN_POINTS - 1, resetsAt: RESET, at: at(5) }, () => 3_000_000);
        expect(small).toEqual({ anchor: first.anchor });
        const closed = stepAnchor(small.anchor, { utilization: 100, resetsAt: RESET, at: at(62) }, (from, to) => (from === at(0) && to === at(62) ? 92_400_000 : 0));
        expect(closed.tokensPerPoint).toBeCloseTo(1_100_000);
        expect(closed.anchor).toEqual({ utilization: 100, resetsAt: RESET, at: at(62) });
    });

    it("re-anchors at a reset, a window that fell back, and an interval nothing was metered over", () => {
        const anchor = { utilization: 40, resetsAt: RESET, at: at(0) };
        expect(stepAnchor(anchor, { utilization: 60, resetsAt: RESET + 5 * 3_600, at: at(10) }, () => 9)).toEqual({ anchor: { utilization: 60, resetsAt: RESET + 5 * 3_600, at: at(10) } });
        expect(stepAnchor(anchor, { utilization: 10, resetsAt: RESET, at: at(10) }, () => 9).tokensPerPoint).toBeUndefined();
        // Moved by somebody else entirely, or before the meter's reach: nothing to learn from.
        expect(stepAnchor(anchor, { utilization: 60, resetsAt: RESET, at: at(10) }, () => 0).tokensPerPoint).toBeUndefined();
        expect(stepAnchor(anchor, { utilization: 60, resetsAt: RESET, at: at(10) }, () => undefined).tokensPerPoint).toBeUndefined();
    });

    it("averages samples, and past a few clamps one far off the figure it has", () => {
        let average = averaged(undefined, 1_000_000, 1);
        expect(average).toEqual({ value: 1_000_000, samples: 1, at: 1 });
        average = averaged(averaged(average, 1_200_000, 2), 1_100_000, 3);
        const settled = average.value;
        const outlier = averaged(average, 1, 4);
        // Clamped to a third of the figure before it moves it.
        expect(outlier.value).toBeCloseTo(settled * 0.7 + (settled / 3) * 0.3);
    });
});

/* A routed provider's gateway picks an account per request, so no turn is filed under one: Kimi, Gemini and Codex had
   learned nothing in two months (2026-12-14). Their pool is learned as the planner judges it, every account's points
   against everything the provider spent. */
describe("learning what one point of a routed provider's pool costs", () => {
    it("closes an interval once the pool's accounts moved far enough between them, and rebases every account", () => {
        const a0 = stepPool(undefined, "a", { utilization: 10, resetsAt: RESET, at: at(0) }, () => 1);
        const b0 = stepPool(a0.pool, "b", { utilization: 20, resetsAt: RESET, at: at(1) }, () => 1);
        // An account first seen joins from its reading, and the interval stays open from the first.
        expect(b0.pool.at).toBe(at(0));
        const a1 = stepPool(b0.pool, "a", { utilization: 13, resetsAt: RESET, at: at(10) }, () => 1);
        expect(a1.tokensPerPoint).toBeUndefined();
        const b1 = stepPool(a1.pool, "b", { utilization: 22, resetsAt: RESET, at: at(11) }, (from, to) => (from === at(0) && to === at(11) ? 5_000_000 : 0));
        // 3 points on a and 2 on b under 5M.
        expect(b1.tokensPerPoint).toBeCloseTo(1_000_000);
        expect(b1.pool).toEqual({
            at: at(11),
            accounts: { a: { base: 13, latest: 13, resetsAt: RESET }, b: { base: 22, latest: 22, resetsAt: RESET } },
        });
    });

    it("re-anchors the pool at an account's reset, and learns nothing from an interval nothing was metered over", () => {
        const pool = { at: at(0), accounts: { a: { base: 40, latest: 50, resetsAt: RESET } } };
        const reset = stepPool(pool, "a", { utilization: 5, resetsAt: RESET + 5 * 3_600, at: at(10) }, () => 9);
        expect(reset).toEqual({ pool: { at: at(10), accounts: { a: { base: 5, latest: 5, resetsAt: RESET + 5 * 3_600 } } } });
        const elsewhere = stepPool(pool, "a", { utilization: 60, resetsAt: RESET, at: at(10) }, () => 0);
        expect(elsewhere.tokensPerPoint).toBeUndefined();
        expect(elsewhere.pool.at).toBe(at(10));
    });
});
