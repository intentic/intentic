import { desktopApp, openDesktopLink } from "../desktop";

// THE HOSTED EDITOR UNDER THE STRIP OF INTENTIC BROWSER'S OWN WINDOW (desktop.ts `inBrowser`, the app's browser/editor.rs):
// the strip lists the sandboxes, as Intentic OS's bar does over the same page.

/** Whether this page stands there. */
export const inIntenticBrowser = (): boolean => desktopApp()?.inBrowser === true;

/** Which sandbox this page is on, for the strip above it to light; nothing outside that window. */
export const announceBrowserSandbox = (id: string | undefined): void => {
    if (inIntenticBrowser()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `at`, ...(id === undefined ? {} : { sandbox: id }) }).toString()}`);
    }
};
