import type { AppCommand, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { desktopApp, openDesktopLink } from "../desktop";

// THE APPS IN A PINNED SANDBOX, TOLD TO THE DESKTOP APP FOR A NEW TAB (2026-12-25). A new tab is the app's own page, which can
// ask a sandbox nothing, so a page of the hosted editor says what each has and which of it runs, as it says how they stand
// (desktopPresence.ts). The app keeps it (its browser/pinned_apps.rs).

/** One program, as a new tab draws it: its mark is a picture or a letter, never a glyph that page would have to fetch. */
export interface DesktopSandboxApp {
    readonly key: string;
    readonly name: string;
    readonly mark: Pick<AppMark, `color` | `image` | `dark`>;
    readonly running: boolean;
    /** What it is also opened with, which the app has on the bar over a window of its on Intentic OS: no page is there to say it.
     *  An app from before them (2026-12-28) leaves them out. */
    readonly commands?: readonly AppCommand[];
}

/** Whether this app offers them, and this page is one of the account's (as desktopPresence.ts `desktopTakesPresence`). */
export const desktopTakesApps = (): boolean => desktopApp()?.pinnedApps === true && window.__INTENTIC_SANDBOX_FACE__ !== true;

const desktopAppsLink = (sandbox: string, apps: readonly DesktopSandboxApp[]): string =>
    `intentic://apps?${new URLSearchParams({ sandbox, list: JSON.stringify(apps) }).toString()}`;

// allow(module-state): what was last said of each sandbox, so a read that found nothing new sends nothing
const sent = new Map<string, string>();

/** Tells the app what `sandbox` has, when that changed since it was last told. */
export const announceDesktopApps = (sandbox: string, apps: readonly DesktopSandboxApp[]): void => {
    if (!desktopTakesApps()) {
        return;
    }
    const link = desktopAppsLink(sandbox, apps);
    if (link !== sent.get(sandbox)) {
        sent.set(sandbox, link);
        openDesktopLink(link);
    }
};
