import "@intentic/testing/dom";
import { useTextSize } from "@intentic/ui/text-size";
import { toAppPx, toScreenPx } from "./uiScale";

/* The trip between the two units. */

// uiScale reads the same text-size singleton this file writes, so both must be the one module instance: every case
// sets the size it asserts against rather than re-evaluating the module.
beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(`data-text-size`);
});

describe(`uiScale`, () => {
    it(`converts a pointer position into the unit widths are stored in`, () => {
        useTextSize().setTextSize(`default`);

        // Comfortable (110%) on the app's 110% base: a drag to 425.92 screen pixels is the 352 the column was measured at.
        expect(toAppPx(425.92)).toBeCloseTo(352);
    });

    it(`survives the round trip at every size`, () => {
        for (const size of [`compact`, `default`, `large`] as const) {
            useTextSize().setTextSize(size);
            expect(toScreenPx(toAppPx(440))).toBe(440);
        }
    });
});
