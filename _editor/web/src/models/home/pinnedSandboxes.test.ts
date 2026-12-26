import "@intentic/testing/dom";
import { adoptPreference, storedPreference } from "@intentic/ui/preference";
import { ACCOUNT_PREFERENCE_KEYS } from "../../app/accountPreferenceKeys";
import { pinnedSandboxes } from "./pinnedSandboxes";

// The words the desktop app keeps this choice in (its browser/pinned.rs) are the ones this reads.
const KEY = `ui-pinned-sandboxes`;

it(`follows the account, and reads what the app says`, () => {
    expect(ACCOUNT_PREFERENCE_KEYS).toContain(KEY);
    expect(pinnedSandboxes.value).toEqual([]);
    adoptPreference(KEY, `cm9x_01.b2`);
    expect(pinnedSandboxes.value).toEqual([`cm9x_01`, `b2`]);
    adoptPreference(KEY, `none`);
    expect(pinnedSandboxes.value).toEqual([]);
});

it(`stores a choice of none as one, which a person who never chose has not`, () => {
    pinnedSandboxes.value = [`a`, `b`];
    expect(storedPreference(KEY)).toBe(`a.b`);
    pinnedSandboxes.value = [];
    expect(storedPreference(KEY)).toBe(`none`);
});
