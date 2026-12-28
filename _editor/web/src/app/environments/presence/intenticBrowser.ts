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

/* WHAT THIS PAGE HAS ON THE BROWSER'S BAR. Said as data, drawn by the browser, and heard back as what was done with it. The
   app checks every word of it and takes all or nothing (its setup_link/bar.rs), so what a person named (a project, a
   colleague) is made to hold here first. */

/** One thing of this page's there. `icon` is one of the kit's glyphs by its name; what is neither written in, read nor chosen
 *  from is pressed. */
export interface BrowserBarItem {
    /** A word (`a-z`, `0-9`, `-`), said back with what was done. */
    readonly id: string;
    readonly icon?: string;
    readonly label: string;
    /** What it does, on a hover, where its label does not say. */
    readonly title?: string;
    /** Its label stands beside its glyph, where there is room. */
    readonly named?: boolean;
    readonly count?: number;
    /** It is what this page shows now. */
    readonly on?: boolean;
    /** In the middle of the bar: one thing at most, and the only place for a field. */
    readonly centre?: boolean;
    readonly off?: boolean;
    readonly tone?: `good` | `warn` | `bad`;
    readonly field?: BrowserBarField;
    readonly gauges?: readonly BrowserBarGauge[];
    readonly choices?: readonly BrowserBarChoice[];
}

export interface BrowserBarField {
    readonly text: string;
    /** The last of what was written there that this page has read. */
    readonly heard: number;
    readonly hint?: string;
    readonly tally?: string;
    readonly busy?: boolean;
    /** What it finds is a list on this page, which the arrow down goes into with the keyboard. */
    readonly into?: boolean;
    readonly toggles?: readonly BrowserBarChoice[];
}

export interface BrowserBarGauge {
    readonly icon?: string;
    readonly label: string;
    readonly value: string;
    /** How full, of a hundred. */
    readonly full: number;
}

export interface BrowserBarChoice {
    readonly id: string;
    readonly icon?: string;
    readonly label: string;
    readonly title?: string;
    readonly on?: boolean;
}

/** Whether there is such a bar over this page; not in a browser, nor in an app from before it (2026-12-25). */
export const browserHasBar = (): boolean => inIntenticBrowser() && desktopApp()?.pageBar === true;

/** Whether it has more than presses, and a middle, so that this page draws none of what it says there. */
export const browserHasControls = (): boolean => browserHasBar() && desktopApp()?.pageControls === true;

// What the app takes (its setup_link/bar.rs), and nothing that turns the text round it.
const MOST = 12;
const MOST_CHOICES = 40;
const LONGEST = 60;
const UNPLAIN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;
const plain = (text: string): string => {
    const letters = Array.from(text.replace(UNPLAIN, ` `).trim());
    return letters.length <= LONGEST ? letters.join(``) : `${letters.slice(0, LONGEST - 1).join(``)}…`;
};
const WORDS = new Set([`label`, `title`, `hint`, `tally`, `value`]);
/** `items` as said to the app: each of its words made to hold, and one that comes to nothing left out. */
const said = (items: readonly BrowserBarItem[]): string =>
    JSON.stringify(items.slice(0, MOST), (key, value: unknown) => {
        if (key === `choices` && Array.isArray(value)) {
            return value.slice(0, MOST_CHOICES);
        }
        return WORDS.has(key) && typeof value === `string` ? plain(value) || undefined : value;
    });

/** What this page has there from now on. */
export const announceBrowserBar = (items: readonly BrowserBarItem[]): void => {
    if (browserHasBar()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `bar`, items: said(items) }).toString()}`, `bar`);
    }
};

/** Asks for the keyboard in the field this page has there as `item`: for a key of this page's that is to put it there. The
 *  browser says no while the person writes in its address. */
export const askBrowserBarKeys = (item: string): void => {
    if (browserHasControls()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `bar-keys`, item }).toString()}`);
    }
};

/** Where what was pressed stands over this page, as parts of its width. */
export interface BrowserBarUnder {
    readonly from: number;
    readonly to: number;
}

/** What was done there. */
export type BrowserBarDone = { readonly id: string } & (
    | { readonly is: `press`; readonly under: BrowserBarUnder | undefined }
    | { readonly is: `text`; readonly text: string; readonly nth: number }
    | { readonly is: `key`; readonly key: string; readonly back: boolean }
    | { readonly is: `choice`; readonly choice: string }
);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === `object` && value !== null;
const underOf = (value: unknown): BrowserBarUnder | undefined =>
    isRecord(value) && typeof value[`from`] === `number` && typeof value[`to`] === `number` ? { from: value[`from`], to: value[`to`] } : undefined;
const doneOf = (detail: unknown): BrowserBarDone | undefined => {
    if (!isRecord(detail) || typeof detail[`id`] !== `string`) {
        return undefined;
    }
    const { id, said: told } = detail;
    if (!isRecord(told)) {
        return { id, is: `press`, under: underOf(detail[`under`]) };
    }
    const { is, text, nth, key, back, choice } = told;
    if (is === `text` && typeof text === `string` && typeof nth === `number`) {
        return { id, is, text, nth };
    }
    if (is === `key` && typeof key === `string`) {
        return { id, is, key, back: back === true };
    }
    return is === `choice` && typeof choice === `string` ? { id, is, choice } : undefined;
};

const PRESSED = `intentic-bar-press`;

/** Hears whatever is done with one of them, until the answer is called. */
export const onBrowserBar = (done: (done: BrowserBarDone) => void): (() => void) => {
    const hear = (event: Event): void => {
        const what = event instanceof CustomEvent ? doneOf(event.detail) : undefined;
        if (what !== undefined) {
            done(what);
        }
    };
    window.addEventListener(PRESSED, hear);
    return () => window.removeEventListener(PRESSED, hear);
};
