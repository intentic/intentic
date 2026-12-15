// A cold start of the installed app at its bare start URL returns to the page it was last on. A link, a notification tap
// or a shortcut names its own destination and keeps it; a browser tab at "/" is a typed address.
//
// On a phone only when that was recent: the system kills a backgrounded app within minutes, so a launch soon after is the
// same visit, and one a day later is a new one. The desktop app returns there however long ago it was, as an editor or a
// chat app does (2026-12-14, the owner: every relaunch landed on Home, a press away from the sandbox and page they were
// on). Home saved no wake for it: the workspace shell dials the active sandbox from Home too, and wakes it when it
// sleeps (useSandbox.ts), so Home cost the same wake and the reader's place besides.
import { parseJsonWith } from "@intentic/base/json";
import { type RouteLocationNormalized, START_LOCATION } from "vue-router";
import { z } from "zod";
import { LAST_ROUTE_KEY, storedValue, storeValue } from "../app/storage/browserStorage";
import { desktopApp } from "../app/environments/desktop";
import { inAppPath } from "../app/environments/inAppPath";

const RECENT_VISIT_MS = 30 * 60_000;
const SavedRoute = z.object({ path: z.string(), at: z.number() });

export const recentRoute = (stored: string | null, now: number, maxAgeMs: number = RECENT_VISIT_MS): string | undefined => {
    // Corrupt browser storage should leave the app at its normal root route.
    const saved = parseJsonWith(stored ?? `null`, SavedRoute);
    const path = saved === undefined ? undefined : inAppPath(saved.path);
    return saved !== undefined && path !== undefined && path !== `/` && now >= saved.at && now - saved.at < maxAgeMs ? path : undefined;
};

// Launched from the home screen (the installed web app, the Android app; `navigator.standalone` is iOS's own flag for it)
// rather than opened in a browser tab.
export const installedApp = (): boolean =>
    globalThis.matchMedia?.(`(display-mode: standalone)`).matches === true || (`standalone` in navigator && navigator.standalone === true);

// The desktop app's workspace window, which the app opens at its bare start URL on every launch (windows.rs
// `show_workspace`). Not on Intentic OS's screen, where the app is the whole screen and "/" is its desktop.
const desktopWorkspace = (): boolean => {
    const app = desktopApp();
    return app !== undefined && app.osShell !== true;
};

// Whether this window goes back to its last page on a cold start, and so keeps note of it.
export const resumesLastPage = (): boolean => installedApp() || desktopWorkspace();

export const rememberRoute = (path: string, now: number): void => storeValue(LAST_ROUTE_KEY, JSON.stringify({ path, at: now }));

export const lastRoute = (now: number): string | undefined =>
    recentRoute(storedValue(LAST_ROUTE_KEY) ?? null, now, desktopWorkspace() ? Number.POSITIVE_INFINITY : RECENT_VISIT_MS);

// Whether a navigation is the app's first, aimed at its bare start URL. "/" redirects to a home page before any guard
// runs, so a guard sees where it went, and the address it was opened at is `redirectedFrom`.
export const coldStartAtRoot = (to: { readonly fullPath: string; readonly redirectedFrom?: { readonly fullPath: string } | undefined }, first: boolean): boolean =>
    first && (to.redirectedFrom ?? to).fullPath === `/`;

// The guard that sends the cold start there (index.ts), and it asks once a page load. The last page is a redirect of the
// same first navigation, which still has "/" as its `redirectedFrom` and START_LOCATION as its `from`: asked again, the
// guard would send it to the last page again, and again. vue-router stops a guard's redirect loop only in a development
// build; in production the page spun in promise callbacks and never drew. _(2026-12-15) The desktop app opened to a
// blank window on every launch once its last page stopped expiring (above); before that only an installed app opened
// within 30 minutes of its last page could hit it._
export const resumeLastPageOnce = (): ((to: RouteLocationNormalized, from: RouteLocationNormalized) => string | true) => {
    let asked = false;
    return (to, from) => {
        if (asked || from !== START_LOCATION) {
            return true;
        }
        asked = true;
        return coldStartAtRoot(to, true) && resumesLastPage() ? (lastRoute(Date.now()) ?? true) : true;
    };
};
