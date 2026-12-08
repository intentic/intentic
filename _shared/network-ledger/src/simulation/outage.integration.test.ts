import { failureOf, seedsOf } from "./sweep.js";

// A third or more of the weight down around the first boundary (P8): nothing is decided or certified while it is
// down, nothing forks, and once it is back every close is decided.
describe("a third of the weight down, then back", () => {
    for (const seed of seedsOf(100_001, 400)) {
        it(`halts without forking and resumes, seed ${String(seed)}`, async () => {
            expect(await failureOf(seed, { outage: true })).toBeUndefined();
        });
    }
});
