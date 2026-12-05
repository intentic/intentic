import { HONEST } from "./byzantine.js";
import { runScenario } from "./scenario.js";
import { chunksOf } from "./sweep.js";

/* THE HARNESS CATCHES A BROKEN ASSUMPTION: three of seven witnesses (3/7 of the weight, more than a third) vote for
   anything, and an owner splits a double spend so each half of the honest witnesses sees one entry. Both entries are
   certified, the observer flags P1, the two certificates are double-vote evidence against exactly the colluders, and
   the close itself convicts them and leaves them out of the set two epochs on. */

describe("a third or more of the weight Byzantine", () => {
    for (const { from, count } of chunksOf(200_001, 40)) {
        it(`certifies a double spend, and the evidence names exactly the colluders, seeds ${String(from)}–${String(from + count - 1)}`, async () => {
            for (let seed = from; seed < from + count; seed++) {
                const report = await runScenario(seed, { witnesses: 7, byzantine: 3, misbehaviour: { ...HONEST, votesAnything: true }, doubleSpend: "split", calm: true, closes: 3 });
                expect(report.violations.some((violation) => violation.startsWith("P1a: conflicting entries certified"))).toBe(true);
                const { evidence, signers } = await report.observer.conflicts(report.verify, report.ledger);
                expect({ seed, signers }).toEqual({ seed, signers: [...report.byzantine] });
                expect(evidence.every((item) => item.kind === "double-vote" && report.byzantine.includes(item.witness))).toBe(true);
                const convicted = [...report.observer.convicted.entries()].find(([, witnesses]) => witnesses.length > 0);
                expect(convicted?.[1]).toEqual(report.byzantine);
                const later = report.observer.setOf((convicted?.[0] ?? 0) + 2)?.members.map((member) => member.witness) ?? [];
                expect(later.filter((witness) => report.byzantine.includes(witness))).toEqual([]);
                expect(later.length).toBe(4);
            }
        });
    }
});
