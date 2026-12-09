import { createDiskLedger } from "./disk-ledger.js";

// One book of what every disk job was promised: a promise counts against any reading that cannot show its growth yet.

describe("the disk ledger", () => {
    test("counts a standing promise against every reading, and a released one only against readings taken before", () => {
        let now = 1_000;
        const ledger = createDiskLedger(() => now);
        const release = ledger.promise(5, "a checkout");
        ledger.promise(3, "a tree");
        expect(ledger.promised(now)).toBe(8);
        now = 2_000;
        release();
        release();
        expect(ledger.promised(1_500)).toBe(8);
        expect(ledger.promised(2_000)).toBe(3);
        expect(ledger.standing()).toEqual([{ bytes: 3, what: "a tree" }]);
    });

    test("a job held open keeps its promises past their release until it ends, holds nesting", () => {
        let now = 1_000;
        const ledger = createDiskLedger(() => now);
        const outer = ledger.hold("c1");
        const inner = ledger.hold("c1");
        const release = ledger.promise(5, "the checkout of c1", "c1");
        ledger.promise(1, "the checkout of c2", "c2")();
        release();
        inner();
        now = 3_000;
        expect(ledger.promised(2_000)).toBe(5);
        outer();
        expect(ledger.promised(2_000)).toBe(5);
        expect(ledger.promised(3_000)).toBe(0);
    });

    test("forgets a release no fresh reading can still predate", () => {
        let now = 0;
        const ledger = createDiskLedger(() => now);
        ledger.promise(5, "a tree")();
        now = 11 * 60_000;
        expect(ledger.promised(-1)).toBe(0);
    });
});
