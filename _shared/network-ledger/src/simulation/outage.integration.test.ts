import { chunksOf, sweep } from "./sweep.js";

// A third or more of the weight down around the first boundary (P8): nothing is decided or certified while it is
// down, nothing forks, and once it is back every close is decided.
describe("a third of the weight down, then back", () => {
    for (const { from, count } of chunksOf(100_001, 400)) {
        it(`halts without forking and resumes, seeds ${String(from)}–${String(from + count - 1)}`, async () => {
            expect(await sweep(from, count, { outage: true })).toEqual([]);
        });
    }
});
