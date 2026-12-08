import { governedChunksOf } from "./sweep.js";

// Governed runs, seeds 300,201 to 300,400: founders bootstrap verifiers and an era by law and hand over,
// verifiers attest persons (some twice under one tag, contested), persons propose and vote, registries register, beside
// every fault the seed draws. Every check after every close, one test a seed, and each chunk of ten reaches contested
// tags, laws taking effect, a handover and registrations.
describe("the governed ledger, seeds 300,201–300,400", () => {
    for (const chunk of governedChunksOf(300_201, 200)) {
        for (const seed of chunk.seeds) {
            it(`holds its properties for seed ${String(seed)}`, async () => {
                expect(await chunk.failureOf(seed)).toBeUndefined();
            });
        }
        const [from, to] = [chunk.seeds[0] ?? 0, chunk.seeds.at(-1) ?? 0];
        it(`reaches contested tags, laws in effect, a handover and registrations over seeds ${String(from)}–${String(to)}`, async () => {
            const reached = await chunk.reached();
            expect({ contested: reached.contested > 0, lawsInEffect: reached.lawsInEffect > 0, handovers: reached.handovers > 0, registrations: reached.registrations > 0 }).toEqual({ contested: true, lawsInEffect: true, handovers: true, registrations: true });
        });
    }
});
