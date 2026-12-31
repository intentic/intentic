import type { BrowserContext, Page } from "playwright";
import type { OpenBrowserResult } from "@intentic/sandbox-contract/schemas/terminal";
import { CHROMIUM_WINDOW_ARGS, ensureDisplay, releaseDisplay } from "../cast/display.js";
import { armDownloads, onDownloadsChanged } from "../downloads/browser-downloads.js";
import { windowChanged } from "../state/window-feed.js";
import { adoptBrowserSession, browserSessionBlankPage, browserSessionContext, browserSessionNewTab, browserSessionRunning, browserWindowRecord } from "./browser-sessions.js";
import { browserFingerprint } from "./fingerprint.js";
import { closingForgets, readOwnTabs, resumeOwnTabs } from "../tabs/own-tabs.js";
import { launchOwnerBrowser } from "./owner-browser.js";
import { readyProtectedVideo } from "./protected-video.js";
import { launchSessionDir } from "./session-store.js";
import { stealthInit } from "./stealth.js";
import { writeTabHelper } from "../tabs/tab-helper.js";

// The person's own browser window: the one the browser view opens when they type an address with nothing open, or press
// + in a window that is not theirs to drive. Not an agent's: no tool call starts it, no turn owns it, and the idle
// reaper leaves it alone (browser-sessions.ts). It is started the way an account's sign-in window is (owner-browser.ts:
// a plain Chromium, attached afterwards) on a display of its own, so its picture is real video and its clicks are real
// input, with a persistent profile, so what they sign into stays signed in the next time they open it.

// The display key and the profile's directory name. A leading underscore is a name no connected account takes, so the
// person's window never shares a display or a profile with one.
export const OWN_BROWSER_SERVER = "_own";
// One window, one name: the view's address for it survives closing and reopening it.
export const OWN_BROWSER_SESSION = "browser-own";

interface OwnBrowserDeps {
    readonly root: string;
    readonly warn: (fields: Record<string, unknown>, message: string) => void;
    // The window's launch and close lines (owner-browser.ts); absent logs them nowhere.
    readonly info?: (fields: Record<string, unknown>, message: string) => void;
}

// Its downloads are listed with it, as they arrive (downloads/browser-downloads.ts).
onDownloadsChanged((profile) => {
    const record = profile === OWN_BROWSER_SERVER ? browserWindowRecord(OWN_BROWSER_SESSION) : undefined;
    if (record !== undefined) {
        windowChanged(record);
    }
});

// One start at a time: a second tab asked for while the window is still coming up waits for it rather than racing a
// second Chromium onto the same profile. Settles with the tab a restore put in front, when it reopened any.
let starting: Promise<string | undefined> | undefined;

// The tab helper's files, written for this launch; a window started without them works, without what they add.
const helperFiles = async (deps: OwnBrowserDeps): Promise<string[]> => {
    try {
        return [await writeTabHelper(deps.root)];
    } catch (error) {
        deps.warn({ err: error }, "own browser: could not write its tab helper");
        return [];
    }
};

// Started with the tabs it had when it last ended without being closed, reopened in order (own-tabs.ts).
const start = async (deps: OwnBrowserDeps): Promise<string | undefined> => {
    let playwright: typeof import("playwright");
    try {
        playwright = await import("playwright");
    } catch {
        throw new Error("the browser is not installed: rebuild the sandbox (Environment card) first");
    }
    const executablePath = playwright.chromium.executablePath();
    let displayReady = false;
    let saved: Awaited<ReturnType<typeof readOwnTabs>>;
    try {
        const [restoredTabs, display, fingerprint, userDataDir, extensions] = await Promise.all([
            readOwnTabs(deps.root),
            ensureDisplay(OWN_BROWSER_SERVER).then((started) => {
                displayReady = true;
                return started;
            }),
            // Leaves by the sandbox's own address, so it claims the sandbox's own place: no exit to agree with.
            browserFingerprint(deps.root, OWN_BROWSER_SERVER),
            launchSessionDir(deps.root, OWN_BROWSER_SERVER).then(async (dir) => {
                await readyProtectedVideo(deps.root, dir, executablePath, { warn: deps.warn });
                return dir;
            }),
            helperFiles(deps),
        ]);
        saved = restoredTabs;
        const owned = await launchOwnerBrowser(playwright, {
            executablePath,
            userDataDir,
            display: display.name,
            fingerprint,
            windowArgs: CHROMIUM_WINDOW_ARGS,
            extensions,
            log: deps.info,
        });
        // Patches residual server tells before the first navigation, as on every other window a person sees.
        await owned.context.addInitScript(stealthInit(fingerprint));
        adoptBrowserSession({
            name: OWN_BROWSER_SESSION,
            server: OWN_BROWSER_SERVER,
            context: owned.context,
            shutdown: closingForgets(deps, owned.close),
            port: Number(new URL(owned.endpoint).port),
        });
        // Into the profile's own downloads folder, listed with the window, rather than wherever Chromium's default puts them.
        await armDownloads({ context: owned.context, profile: OWN_BROWSER_SERVER, root: deps.root });
    } catch (err) {
        // Nothing is on the display now; a later open starts a fresh one.
        if (displayReady) {
            releaseDisplay(OWN_BROWSER_SERVER);
        }
        throw err;
    }
    return resumeOwnTabs(deps, OWN_BROWSER_SESSION, saved);
};

// Sends a tab on its way without waiting for the page to load: the window answers as soon as it can be watched, and the
// picture shows the page arriving like any browser does.
const go = (page: Page, url: string | undefined, deps: OwnBrowserDeps): void => {
    if (url === undefined || url === "") {
        return;
    }
    void page.goto(url, { waitUntil: "commit" }).catch((err: unknown) => deps.warn({ err, url }, "own browser: navigation failed"));
};

/**
 * Opens a tab in the person's own window, starting the window first if it isn't running. A start that reopened the
 * window's kept tabs answers, for no address, the one it put in front; an address still gets a tab of its own.
 * `signIn` is the person's own for that address, brought from their computer (webext/page-open.ts): in the profile before
 * the page asks for anything, so it comes up signed in.
 */
export const openOwnBrowser = async (
    deps: OwnBrowserDeps,
    url: string | undefined,
    signIn: Parameters<BrowserContext["addCookies"]>[0] = [],
): Promise<OpenBrowserResult> => {
    let started = false;
    let restored: string | undefined;
    if (!browserSessionRunning(OWN_BROWSER_SESSION)) {
        if (starting === undefined) {
            started = true;
            starting = start(deps).finally(() => {
                starting = undefined;
            });
        }
        restored = await starting;
    }
    if (started && restored !== undefined && (url === undefined || url === "")) {
        return { name: OWN_BROWSER_SESSION, pageId: restored };
    }
    if (signIn.length > 0) {
        await (await browserSessionContext(OWN_BROWSER_SESSION))?.addCookies(signIn);
    }
    // The window a start just opened already has its blank tab; the first address belongs in it, unless a restore put a
    // kept tab there.
    const blank = started && restored === undefined ? browserSessionBlankPage(OWN_BROWSER_SESSION) : undefined;
    if (blank !== undefined) {
        go(blank.page, url, deps);
        return { name: OWN_BROWSER_SESSION, pageId: blank.id };
    }
    const tab = await browserSessionNewTab(OWN_BROWSER_SESSION);
    if (tab === undefined) {
        throw new Error("your browser window closed while the tab was opening");
    }
    go(tab.page, url, deps);
    return tab.id === undefined ? { name: OWN_BROWSER_SESSION } : { name: OWN_BROWSER_SESSION, pageId: tab.id };
};
