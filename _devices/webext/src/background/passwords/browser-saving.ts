// THE BROWSER'S OWN "SAVE PASSWORD?": while this extension saves every sign-in into Passwords, the browser asking the
// same question again is the second ask the person should never see. The optional `privacy` permission lets the
// extension hold the browser's `passwordSavingEnabled` off; `clear` gives the person's own setting back, and the browser
// gives it back by itself when the extension is turned off or removed. Asked for only in the click that turns saving
// on (or the popup's "Stop asking"), never at install: a permission with a warning added to the manifest's required
// ones disables the extension on its next auto-update until the person accepts it.

/**
 * - `quieted`: this extension holds the browser's own saving off.
 * - `asks`: the browser's own saving is on, and this extension could hold it off.
 * - `off`: the person turned the browser's own saving off themselves.
 * - `managed`: a policy or another extension decides it.
 * - `unknown`: without the `privacy` permission nothing can be read.
 */
export type BrowserSaving = "quieted" | "asks" | "off" | "managed" | "unknown";

const setting = (): chrome.ChromeSetting<boolean> | undefined => chrome.privacy?.services.passwordSavingEnabled;

export const browserSaving = async (): Promise<BrowserSaving> => {
    const saving = setting();
    if (saving === undefined) {
        return "unknown";
    }
    try {
        const { value, levelOfControl } = await saving.get({});
        if (levelOfControl === "controlled_by_this_extension") {
            return value ? "asks" : "quieted";
        }
        if (levelOfControl === "controllable_by_this_extension") {
            return value ? "asks" : "off";
        }
        return value ? "managed" : "off";
    } catch (error) {
        console.warn("intentic: the browser's own password saving could not be read", error);
        return "unknown";
    }
};

/** Holds the browser's own saving off; false when it cannot (no permission, or a policy decides it). */
export const quietBrowserSaving = async (): Promise<boolean> => {
    const saving = setting();
    if (saving === undefined) {
        return false;
    }
    const { levelOfControl } = await saving.get({});
    if (levelOfControl !== "controllable_by_this_extension" && levelOfControl !== "controlled_by_this_extension") {
        return false;
    }
    await saving.set({ value: false });
    return true;
};

/** Gives the browser's own saving back to the person's setting, when this extension holds it. */
export const restoreBrowserSaving = async (): Promise<void> => {
    const saving = setting();
    if (saving === undefined) {
        return;
    }
    const { levelOfControl } = await saving.get({});
    if (levelOfControl === "controlled_by_this_extension") {
        await saving.clear({});
    }
};
