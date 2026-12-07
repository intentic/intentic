import { closingLedger } from "./closeLedger";

// Pins the undo window's bookkeeping: a closed tab stays out of lists until a little past its deadline, can be taken
// back only before that deadline, and is taken back once.

describe(`a closed tab's undo window`, () => {
    it(`hides the tab from lists until a little past its deadline, then forgets it`, () => {
        const ledger = closingLedger();
        ledger.hold(`web-1`, 10_000);
        expect([0, 9_999, 10_000, 14_999].map((now) => ledger.hides(`web-1`, now))).toEqual([true, true, true, true]);
        expect(ledger.hides(`web-1`, 15_000)).toBe(false);
        // Forgotten for good: an earlier clock does not bring it back.
        expect(ledger.hides(`web-1`, 0)).toBe(false);
        expect(ledger.hides(`web-2`, 0)).toBe(false);
    });

    it(`takes a close back only inside its window, and only once`, () => {
        const ledger = closingLedger();
        ledger.hold(`web-1`, 10_000);
        ledger.hold(`web-2`, 10_000);
        expect(ledger.release(`web-1`, 9_999)).toBe(true);
        expect(ledger.hides(`web-1`, 9_999)).toBe(false);
        expect(ledger.release(`web-1`, 9_999)).toBe(false);
        // Lapsed: the session is ended or about to be, so there is nothing to bring back.
        expect(ledger.release(`web-2`, 10_000)).toBe(false);
        expect(ledger.release(`never-closed`, 0)).toBe(false);
    });

    it(`moves the deadline when the close is held again, as the daemon's own answer replaces the guess`, () => {
        const ledger = closingLedger();
        ledger.hold(`web-1`, 10_000);
        ledger.hold(`web-1`, 12_000);
        expect(ledger.release(`web-1`, 11_000)).toBe(true);
    });
});
