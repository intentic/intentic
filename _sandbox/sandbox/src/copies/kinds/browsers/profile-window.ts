import { pollUntil } from "@intentic/base/async";
import { closeBrowserSession } from "../../../browser/sessions/browser-sessions.js";
import { OWN_BROWSER_SERVER, OWN_BROWSER_SESSION } from "../../../browser/sessions/own-browser.js";
import { profileHolder, sessionDir } from "../../../browser/sessions/session-store.js";
import { takeProfile } from "../../../browser/sessions/sharing/profile-takeover.js";

// A profile about to be replaced, taken from whatever browser has it open: an agent's gives it up as it does to its owner's
// window, the owner's own window and one on their screen are closed as they would close them. What a browser holds in memory
// is written out as it ends, so what is set aside for the undo is what it had.

const ENDS_WITHIN_MS = 15_000;

const ended = async (dir: string): Promise<boolean> => {
    const pid = await profileHolder(dir);
    if (pid !== undefined) {
        try {
            process.kill(pid, "SIGTERM");
        } catch {
            // it ended by itself just now.
        }
    }
    return await pollUntil(async () => (await profileHolder(dir)) === undefined, { timeoutMs: ENDS_WITHIN_MS, intervalMs: 100 });
};

/** Closes the profile's browser and keeps another from starting until the answer is called; undefined when it stays open. */
export const takeFromWindow = async (root: string, owner: string): Promise<(() => void) | undefined> => {
    if (owner === OWN_BROWSER_SERVER) {
        await closeBrowserSession(OWN_BROWSER_SESSION);
    }
    const taken = takeProfile(owner);
    if (taken === undefined) {
        return undefined;
    }
    await taken.free;
    if (await ended(sessionDir(root, owner))) {
        return taken.release;
    }
    taken.release();
    return undefined;
};
