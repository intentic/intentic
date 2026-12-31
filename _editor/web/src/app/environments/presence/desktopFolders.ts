import { openDesktopLink } from "../desktop";
import { onOsScreen } from "../osScreen";

// THE FOLDERS OF THE SANDBOX THIS PC CAME WITH, TOLD TO THE DESKTOP APP FOR A NEW TAB (2026-12-29). On Intentic OS that is where
// the person's files are, and a new tab is a page that can list none of them, so a page of the hosted editor says which there
// are, as it says the apps (desktopApps.ts). The app keeps it (its browser/own_folders.rs).

export interface DesktopFolder {
    /** From the root of the sandbox's files down. */
    readonly path: string;
    /** The person put it on a new tab. */
    readonly pinned?: true;
    /** They open files out of it again and again. */
    readonly often?: true;
}

/** Whether this is such a PC, and this page is one of the account's (as desktopApps.ts `desktopTakesApps`). */
export const desktopTakesFolders = (): boolean => onOsScreen() && window.__INTENTIC_SANDBOX_FACE__ !== true;

// allow(module-state): what was last said, so a read that found nothing new sends nothing
let sent: string | undefined;

/** Tells the app which folders `sandbox` has, those to be offered first in front, when that changed since it was last told. */
export const announceDesktopFolders = (sandbox: string, folders: readonly DesktopFolder[]): void => {
    if (!desktopTakesFolders()) {
        return;
    }
    const link = `intentic://folders?${new URLSearchParams({ sandbox, list: JSON.stringify(folders) }).toString()}`;
    if (link !== sent) {
        sent = link;
        openDesktopLink(link);
    }
};
