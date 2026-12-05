import { chunksOf, sweepGoverned } from "./sweep.js";

// Governed runs, seeds 300,401 to 300,600: founders bootstrap verifiers and an era by law and hand over,
// verifiers attest persons (some twice under one tag, contested), persons propose and vote, registries register, beside
// every fault the seed draws. Every check after every close, and each chunk reaches contested tags, laws taking effect,
// a handover and registrations.
describe("the governed ledger, seeds 300,401–300,600", () => {
    for (const { from, count } of chunksOf(300_401, 200, 20)) {
        it(`holds its properties for seeds ${String(from)}–${String(from + count - 1)}`, async () => {
            const { failures, reached } = await sweepGoverned(from, count);
            expect(failures).toEqual([]);
            expect({ contested: reached.contested > 0, lawsInEffect: reached.lawsInEffect > 0, handovers: reached.handovers > 0, registrations: reached.registrations > 0 }).toEqual({ contested: true, lawsInEffect: true, handovers: true, registrations: true });
        });
    }
});
