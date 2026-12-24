import { allowance } from "./allowance.js";

describe("an allowance per key", () => {
    it("lets so many through at once, then one each interval, and is whole again after a quiet spell", () => {
        const tries = allowance(3, 1000);
        expect([1, 2, 3, 4].map(() => tries.spend("a", 0))).toEqual([true, true, true, false]);
        expect(tries.spend("a", 999)).toBe(false);
        expect([tries.spend("a", 1000), tries.spend("a", 1000)]).toEqual([true, false]);
        expect([1, 2, 3, 4].map(() => tries.spend("a", 10_000))).toEqual([true, true, true, false]);
    });

    it("keeps each key's own, and asking spends nothing", () => {
        const tries = allowance(1, 1000);
        expect([tries.left("a", 0), tries.left("a", 0), tries.spend("a", 0), tries.left("a", 0)]).toEqual([true, true, true, false]);
        expect(tries.spend("b", 0)).toBe(true);
    });

    it("forgets keys that are whole again, and holds no more than its bound between sweeps", () => {
        const tries = allowance(2, 1000, 100);
        for (let key = 0; key < 1000; key++) {
            tries.spend(`stranger-${String(key)}`, 0);
        }
        expect(tries.size()).toBe(100);
        tries.spend("later", 5000);
        expect(tries.size()).toBe(1);
    });
});
