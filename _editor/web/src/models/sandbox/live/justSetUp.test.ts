import "@intentic/testing/dom";
import { lastSetUp, markJustSetUp, startingFirst } from "./justSetUp";
import { doneSettingUp, markSettingUp } from "./settingUp";

// Pins when a quiet sandbox is at its first start rather than offline: from the moment a setup here waits on it, through
// the hand-over, until the few minutes after that are over.

it(`counts a sandbox as starting while a setup here waits on it, and for a while after it opened`, () => {
    expect(startingFirst(undefined)).toBe(false);
    expect(startingFirst(`s1`)).toBe(false);
    markSettingUp(`s1`);
    expect(startingFirst(`s1`)).toBe(true);
    doneSettingUp(`s1`);
    expect(startingFirst(`s1`)).toBe(false);
    markJustSetUp(`s1`);
    expect({ starting: startingFirst(`s1`), last: lastSetUp.value?.sandbox }).toEqual({ starting: true, last: `s1` });
    markJustSetUp(`s1`, Date.now() - 6 * 60_000);
    expect(startingFirst(`s1`)).toBe(false);
});
