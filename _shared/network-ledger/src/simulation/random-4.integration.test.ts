import { chunksOf, sweep } from "./sweep.js";

// Random runs, seeds 1501 to 2000: every fault the seed draws, fewer than a third of the weight
// Byzantine. P1, P2, P3, P4, nothing lost, no honest witness convicted, and every close decided.
describe("the simulated ledger, seeds 1501–2000", () => {
    for (const { from, count } of chunksOf(1501, 500)) {
        it(`holds its properties for seeds ${String(from)}–${String(from + count - 1)}`, async () => {
            expect(await sweep(from, count)).toEqual([]);
        });
    }
});
