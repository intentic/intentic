import type { HoverPoint, TextWait } from "./actions.js";
import type { ConsoleRead } from "./console.js";
import type { FramesOptions, RawFrames } from "./frames.js";
import type { RefDescription } from "./in-page/index.js";
import type { PageState } from "./page.js";
import type { FileChooser, PageDialog } from "./watch.js";

// Drives a browser by what's on the page, not pixel coordinates, which break on scroll/resize; acting by
// reference works at any window size. Knows nothing about agents, scopes, or sandboxes; whether an action is
// allowed is decided before this is called. A `target` is an [e…] ref from the last snapshot or a CSS selector that
// matches one element (actions.ts). While a JavaScript dialog holds the page, every call that runs in it throws
// DialogOpenError, and an action during which one opens returns as soon as it does: `dialog()` says which.

export interface Browser {
    // Ensures a browser is running and, given a URL, showing it in a new tab; returns the page as it then stands.
    readonly open: (url?: string) => Promise<PageState>;
    // The tab these calls act on goes to `url`; with no browser or no tab open yet, it is `open`.
    readonly navigate: (url: string) => Promise<void>;
    // One step back in the tab's history, once the page it goes to has committed; false when there is no earlier page.
    readonly back: () => Promise<boolean>;
    // What the page shows right now, with fresh refs. Call it after anything that might have changed the page.
    readonly snapshot: () => Promise<PageState>;
    // What acting on `target` is about: what it is called, and whether money, a password or a deletion hangs on it.
    readonly describe: (target: string) => Promise<Pick<RefDescription, "name" | "sensitive">>;
    readonly click: (target: string) => Promise<void>;
    // Focus the element and enter text. `submit` presses Enter afterwards, the ordinary end of filling a field. Answers what
    // the page made of the text, when it changed it.
    readonly fill: (target: string, text: string, submit?: boolean) => Promise<string | undefined>;
    // A key for the page as a whole, in Playwright's vocabulary or @intentic/desktop-automation's (keys.ts).
    readonly press: (combo: string) => Promise<void>;
    // The mouse over the element's centre, as a pointer would be: :hover styles, mouseover and mouseenter all follow.
    readonly hover: (target: string) => Promise<HoverPoint>;
    // Picks options of a <select> by value or label; answers the labels picked.
    readonly selectOption: (target: string, values: readonly string[]) => Promise<readonly string[]>;
    // Puts files (paths on this machine) into the file input `target` names, or, without one, the input whose chooser
    // is waiting (`fileChooser()`); the page hears input and change as from a person's pick.
    readonly setFiles: (target: string | undefined, paths: readonly string[]) => Promise<void>;
    // Lets go of a waiting chooser without files; false when none was waiting.
    readonly cancelFileChooser: () => boolean;
    // Until `text` is on the page and `textGone` is off it, within `timeoutMs`; answers how things stood when it ended.
    readonly waitForText: (text: string | undefined, textGone: string | undefined, timeoutMs: number) => Promise<TextWait & { readonly waitedMs: number }>;
    // The JavaScript dialog holding the page, if one is.
    readonly dialog: () => PageDialog | undefined;
    // A file chooser a click or key opened, intercepted rather than shown, waiting for setFiles.
    readonly fileChooser: () => FileChooser | undefined;
    // Accepts or dismisses the open dialog (a prompt's answer in `promptText`); answers the dialog it closed.
    readonly handleDialog: (accept: boolean, promptText?: string) => Promise<PageDialog>;
    // The page as readable text, what a person would get by selecting all of it, minus the chrome.
    readonly text: () => Promise<string>;
    // The visible page, or the visible part of the element `selector` names (a game's canvas), as its GPU composited it.
    readonly screenshot: (selector?: string) => Promise<PageShot>;
    // What the page logged, threw and had the browser log about it, since these tools attached to its tab.
    readonly console: () => Promise<ConsoleRead>;
    // Runs a JavaScript expression in the page, awaiting a promise, within `timeoutMs`; answers its value as JSON text.
    readonly evaluate: (expression: string, timeoutMs: number) => Promise<string>;
    // Times animation frames in the page, after an optional condition, and names the GPU that drew them (frames.ts).
    readonly frames: (options: FramesOptions) => Promise<RawFrames>;
    // The tab these calls act on; or, with none opened, read or selected yet (`chosen` false), the one they would.
    readonly current: () => Promise<{ readonly id: string; readonly url: string; readonly chosen: boolean } | undefined>;
    readonly tabs: () => Promise<{ readonly id: string; readonly title: string; readonly url: string; readonly active: boolean; readonly theirs?: boolean }[]>;
    readonly selectTab: (id: string) => Promise<PageState>;
    // After a click, fill or key: until the DOM goes quiet, or the next document parses when the action navigated,
    // within the 500 ms this used to sleep (settle.ts, 2026-10-20).
    readonly settleAfterAction: () => Promise<void>;
    // Lets go of the connection; does not close the user's browser, which may predate this agent attaching to it.
    readonly disconnect: () => Promise<void>;
}

export interface PageShot {
    readonly png: Buffer;
    // The image's own size in pixels.
    readonly width: number;
    readonly height: number;
    // What it shows: "the visible page", or the element ("canvas#game").
    readonly what: string;
    // The captured area in CSS pixels, and the page's device pixel ratio, so a shrunk image can be read back to the page.
    readonly cssWidth: number;
    readonly cssHeight: number;
    readonly devicePixelRatio: number;
}

export const NO_BROWSER = "No browser of this agent's is open.";
export const OPEN_FIRST = "Open a page first: that starts one.";

// A browser call that got no answer within its deadline: told apart by its class, never by its words.
export class BrowserTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BrowserTimeoutError";
    }
}

// A browser action that failed, with a sentence naming what would fix it. Same shape as
// @intentic/desktop-automation's error, so every caller surfaces the message identically.
export class BrowserError extends Error {
    readonly hint: string | undefined;
    constructor(message: string, hint?: string) {
        super(message);
        this.name = "BrowserError";
        this.hint = hint;
    }
}

// A call that cannot run in the page while a JavaScript dialog holds it: the page's main thread is stopped until the
// dialog is answered.
export class DialogOpenError extends BrowserError {
    readonly dialog: PageDialog;
    constructor(dialog: PageDialog) {
        super(`A ${dialog.type} dialog is open on this page${dialog.message.length > 0 ? ` ("${dialog.message}")` : ""}, and the page can do nothing until it is answered.`, "Accept or dismiss it first.");
        this.name = "DialogOpenError";
        this.dialog = dialog;
    }
}
