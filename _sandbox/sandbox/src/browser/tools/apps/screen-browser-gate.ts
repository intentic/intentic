import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { errorMessage, isMissing } from "@intentic/base/errors";
import { statePath } from "../../../state-paths.js";
import type { SitePolicy } from "./cdp-site-rules.js";
import type { ScreenBrowserSites } from "./screen-browser-sites.js";
import { type SiteFilterOptions, type SiteFilterProxy, startSiteFilterProxy } from "./site-filter-proxy.js";

// The sandbox's browser on the owner's screen, behind browser_connect (app-attach.ts). A browser bin/on-screen started on the owner's screen
// keeps its profile at `<profiles>/_on-screen-<browser>` and holds whatever they sign into there, so an agent reaches it
// only through the site filter (site-filter-proxy.ts), and only for the sites the owner allowed in Sandbox ▸ Access ▸
// Allowed (screen-browser-sites.ts). Every other app, an Electron app or a Chromium the agent started with a profile of
// its own, is attached as before.

/** Where the owner allows sites, as the agent is told. */
const SITES_PLACE = `Intentic, under Sandbox ▸ Access ▸ Allowed ("Sandbox browser on your screen")`;

/** What the agent reads when that browser refuses it: a site (`host`), or everything while agents are paused. */
const screenSiteRefusal = (host: string | undefined): string =>
    host === undefined
        ? `The owner has paused agents in this sandbox's browser on their screen. Only the owner can let agents back in, in ${SITES_PLACE}. Do not look for another way in (its port, its profile).`
        : `${host} is not one of the sites the owner lets agents use in this sandbox's browser on their screen. Only the owner can allow it, in ${SITES_PLACE}. Do not look for another way in (the browser's port, its profile, another tab).`;

const NO_SITES =
    `This is this sandbox's browser on the owner's screen, which they sign into themselves, and they have not let agents use any site in it yet. Only the owner can allow sites, in ${SITES_PLACE}. ` +
    `Do not look for another way in (the browser's port, its profile). ` +
    "For a page that needs none of the owner's sign-ins, this server's own browser serves (browser_navigate without browser_connect).";

const NO_GATE = `This is this sandbox's browser on the owner's screen, and this server cannot ask which sites the owner lets agents use in it, so it was not connected. The owner allows sites in ${SITES_PLACE}.`;

export interface ScreenBrowserGate {
    // Where bin/on-screen keeps its browsers' profiles: $WORKSPACE_ROOT/.intentic/local/browser.
    readonly profilesDir: string;
    readonly sites: Pick<ScreenBrowserSites, "get" | "watch">;
    // The marker's words on each page an agent holds.
    readonly marker: string;
    // Starts the filter in front of the browser's socket; tests stand one in.
    readonly startFilter?: (options: SiteFilterOptions) => Promise<SiteFilterProxy>;
    readonly log?: ((message: string) => void) | undefined;
}

/** The owner's browser behind its filter, for as long as the agent holds it. */
export interface GatedBrowser {
    // The filter's socket, which the agent's backend connects to instead of the browser's.
    readonly socket: string;
    // The sites allowed when it was connected, for the connected note.
    readonly sites: readonly string[];
    // What the agent should be told since it was last asked (a page taken out of its reach).
    readonly notes: () => readonly string[];
    readonly close: () => void;
}

/** bin/on-screen's profiles where no gate names them: the owner's browser is still told apart, and refused. */
export const DEFAULT_SCREEN_PROFILES = statePath(WORKSPACE_ROOT, ".intentic/local/browser/");

const PROFILE_FLAG = /(?:^|\s)--user-data-dir(?:=|\s+)(\S+)/;
const ON_SCREEN_PREFIX = "_on-screen-";

/** The browser name when the listener, `commands[0]`, is a browser started with one of on-screen's profiles under
 * `profilesDir` (`chromium` for `_on-screen-chromium`); undefined for any other app. */
export const onScreenBrowserOf = (commands: readonly string[], profilesDir: string): string | undefined => {
    const profile = PROFILE_FLAG.exec(commands[0] ?? "")?.[1];
    if (profile === undefined) {
        return undefined;
    }
    const first = insideRel(resolve(profilesDir), resolve(profile))?.split("/")[0] ?? "";
    return first.startsWith(ON_SCREEN_PREFIX) ? first.slice(ON_SCREEN_PREFIX.length) : undefined;
};

/** Whether this sandbox ever opened a browser on the owner's screen: one of on-screen's profiles is under `profilesDir`. */
export const screenBrowserOpened = async (profilesDir: string): Promise<boolean> => {
    try {
        return (await readdir(profilesDir)).some((name) => name.startsWith(ON_SCREEN_PREFIX));
    } catch (error) {
        // No browser of any kind has run here yet, so the folder is not made.
        if (isMissing(error)) {
            return false;
        }
        throw error;
    }
};

const policyOf = (access: ScreenBrowserAccess): SitePolicy => ({ paused: access.paused, sites: access.sites.map((entry) => entry.site) });

/** The filter in front of the owner's browser at `socket`, following the owner's list as it changes; or why the agent
 * cannot have it: no gate to ask, agents paused, or no site allowed. */
export const openScreenBrowser = async (gate: ScreenBrowserGate | undefined, socket: string): Promise<GatedBrowser | { readonly refusal: string }> => {
    if (gate === undefined) {
        return { refusal: NO_GATE };
    }
    let policy = policyOf(await gate.sites.get());
    if (policy.paused) {
        return { refusal: screenSiteRefusal(undefined) };
    }
    if (policy.sites.length === 0) {
        return { refusal: NO_SITES };
    }
    // Heard from before the filter starts, so a site taken away or a pause while it starts counts too.
    let filter: SiteFilterProxy | undefined;
    const unwatch = gate.sites.watch((access) => {
        policy = policyOf(access);
        filter?.recheck();
    });
    try {
        filter = await (gate.startFilter ?? startSiteFilterProxy)({
            upstream: socket,
            policy: () => policy,
            refusal: screenSiteRefusal,
            marker: gate.marker,
            log: gate.log,
        });
    } catch (error) {
        unwatch();
        return { refusal: `The browser on the owner's screen did not answer on its DevTools socket (${errorMessage(error)}), so it was not connected.` };
    }
    const { endpoint, notes, close } = filter;
    return {
        socket: endpoint,
        sites: policy.sites,
        notes,
        close: () => {
            unwatch();
            void close();
        },
    };
};
