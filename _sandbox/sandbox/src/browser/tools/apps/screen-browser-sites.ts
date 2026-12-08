import { join } from "node:path";
import {
    NO_SCREEN_BROWSER_ACCESS,
    type ScreenBrowserAccess,
    ScreenBrowserAccessSchema,
    type ScreenBrowserAccessWrite,
    screenBrowserSite,
} from "@intentic/sandbox-contract/schemas/screen-browser";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDocument } from "../../../store/open-document.js";
import { authRootOf } from "../../../state-paths.js";

// The sites the owner lets this sandbox's agents use in the browser it shows on their screen (schemas/screen-browser.ts),
// kept on the auth root beside the other trust files a turn must not edit: off the file routes, the tree walk and the
// search index. Read by browser_connect's site filter at every decision (app-attach.ts, site-filter-proxy.ts), written
// only by the owner's route (screen-browser.routes.ts). An agent running as root can still write the file: this is a
// consent gate on its tools, not a wall.

export const screenBrowserSitesDocument = defineDocument({
    root: "auth",
    path: "screen-browser-sites.json",
    schema: ScreenBrowserAccessSchema,
});

export interface ScreenBrowserSites {
    readonly get: () => Promise<ScreenBrowserAccess>;
    // The owner's whole choice; each kept site keeps when it was first allowed. Answers what was stored.
    readonly set: (write: ScreenBrowserAccessWrite, now?: Date) => Promise<ScreenBrowserAccess>;
    // Told each change written through any handle on the same file, until the returned call.
    readonly watch: (listener: (access: ScreenBrowserAccess) => void) => () => void;
}

// Per file, so a change written through one handle reaches the attachments watching through another.
const watchers = new Map<string, Set<(access: ScreenBrowserAccess) => void>>();

/** Each site once, as screenBrowserSite reads it, in the order given; one already allowed keeps its addedAt. */
const nextAccess = (current: ScreenBrowserAccess, write: ScreenBrowserAccessWrite, now: Date): ScreenBrowserAccess => {
    const added = new Map(current.sites.map((entry) => [entry.site, entry.addedAt]));
    const sites = [...new Set(write.sites.map(screenBrowserSite).filter((site): site is string => site !== undefined))];
    return { paused: write.paused, sites: sites.map((site) => ({ site, addedAt: added.get(site) ?? now.toISOString() })) };
};

export const fileScreenBrowserSites = (path: string): ScreenBrowserSites => {
    // Unreadable reads as nothing allowed: the gate fails closed.
    const file = openDocument(screenBrowserSitesDocument, path, { mode: 0o600, fallback: () => ({ ...NO_SCREEN_BROWSER_ACCESS, sites: [] }) });
    return {
        get: () => file.read(),
        set: async (write, now = new Date()) => {
            const stored = await file.update((current) => nextAccess(current, write, now));
            for (const listener of watchers.get(path) ?? []) {
                listener(stored);
            }
            return stored;
        },
        watch: (listener) => {
            const listeners = watchers.get(path) ?? new Set();
            watchers.set(path, listeners);
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};

/** This sandbox's file: on the auth root, wherever AGENT_AUTH_DIR moved it. */
export const screenBrowserSitesOf = (workspaceRoot: string, agentAuthDir = ""): ScreenBrowserSites =>
    fileScreenBrowserSites(join(authRootOf({ agentAuthDir, workspaceRoot }), screenBrowserSitesDocument.path));
