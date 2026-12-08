import { failureOf, seedsOf } from "./sweep.js";

// Random runs, seeds 2001 to 2500: every fault the seed draws, fewer than a third of the weight
// Byzantine. P1, P2, P3, P4, nothing lost, no honest witness convicted, and every close decided.
describe("the simulated ledger, seeds 2001–2500", () => {
    for (const seed of seedsOf(2001, 500)) {
        it(`holds its properties for seed ${String(seed)}`, async () => {
            expect(await failureOf(seed)).toBeUndefined();
        });
    }
});
