import { desktopApp, openDesktopLink } from "../desktop";

// THE HOSTED EDITOR IN A TAB OF INTENTIC BROWSER (desktop.ts `inBrowser`, the app's browser/editor.rs): each sandbox opened
// there is a tab of its own, found on a new tab, so the page draws no list of them. The browser's bar is over the page as it
// is over a website's, with a part of it for what the page wants pressed (the app's browser/bar.rs).

/** Whether this page stands there. */
export const inIntenticBrowser = (): boolean => desktopApp()?.inBrowser === true;

/** Which sandbox this page is on, for its tab to be called by; nothing outside that window. */
export const announceBrowserSandbox = (id: string | undefined): void => {
    if (inIntenticBrowser()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `at`, ...(id === undefined ? {} : { sandbox: id }) }).toString()}`);
    }
};

/** Whether this page's tab goes back to being a new tab when asked; not in an app from before it (2026-12-27). */
export const endsOnNewTab = (): boolean => inIntenticBrowser() && desktopApp()?.signInEnds === true;

/** The person is signed in, and no page of the editor's was what they were after: their new tab again, sandboxes on it. */
export const endSignIn = (): void => openDesktopLink(`intentic://window?do=signed-in`);

/** One thing of this page's on the browser's bar. The browser draws it: `icon` is one of the kit's glyphs by its name. */
export interface BrowserBarItem {
    /** A word, said back as it is pressed. */
    readonly id: string;
    readonly icon: string;
    readonly label: string;
    /** It is what this page shows now. */
    readonly on: boolean;
}

/** Whether there is such a bar over this page; not in a browser, nor in an app from before it (2026-12-25). */
export const browserHasBar = (): boolean => inIntenticBrowser() && desktopApp()?.pageBar === true;

/** What this page has there from now on. */
export const announceBrowserBar = (items: readonly BrowserBarItem[]): void => {
    if (browserHasBar()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `bar`, items: JSON.stringify(items) }).toString()}`);
    }
};

const PRESSED = `intentic-bar-press`;

/** Hears each press on one of them, until the answer is called. */
export const onBrowserBar = (pressed: (id: string) => void): (() => void) => {
    const hear = (event: Event): void => {
        const id = event instanceof CustomEvent ? (event.detail as { readonly id?: unknown } | null)?.id : undefined;
        if (typeof id === `string`) {
            pressed(id);
        }
    };
    window.addEventListener(PRESSED, hear);
    return () => window.removeEventListener(PRESSED, hear);
};
