import { holdDisplay, releaseDisplay } from "../../cast/display.js";
import { endAgentBrowsers } from "./agent-browsers.js";
import { acquireProfileLock, releaseProfileLock } from "../session-store.js";

// An account's profile, and the display it is drawn on, taken for its owner's window from whichever agents had it open.
export interface TakenProfile {
    // Settles once every agent's browser on the profile is gone, and another may start on it.
    readonly free: Promise<void>;
    // Gives both back, once the window is closed; safe while `free` is still pending.
    readonly release: () => void;
}

/** Undefined when another window already has the profile. */
export const takeProfile = (profile: string): TakenProfile | undefined => {
    if (!acquireProfileLock(profile)) {
        return undefined;
    }
    // Held first: an agent's session lets go of this display when it notices its browser ended, by then under the
    // window, and so does the session of an agent's call refused meanwhile.
    const unholdDisplay = holdDisplay(profile);
    return {
        free: endAgentBrowsers(profile),
        release: () => {
            releaseProfileLock(profile);
            // The window is the display's only user by now: the agents' browsers were ended, and browser-tools.ts refuses
            // an owner whose profile is open. Without this the X server outlived every sign-in that ever happened here.
            unholdDisplay();
            releaseDisplay(profile);
        },
    };
};
