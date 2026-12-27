import { NO_SCREEN_BROWSER_ACCESS, type ScreenBrowserAccess, type ScreenBrowserAccessWrite, screenBrowserSite } from "@intentic/sandbox-contract/schemas/screen-browser";
import { type Grants, grantId } from "../../../grants/grants.js";

// The sites the owner lets this sandbox's agents use in the browser it shows on their screen (schemas/screen-browser.ts),
// one yes in the ledger with its pause (grants/grants.ts `screen-browser`). Read by browser_connect's site filter at every
// decision (app-attach.ts, site-filter-proxy.ts), written only by the owner's route (screen-browser.routes.ts). An agent
// running as root can still write the file: this is a consent gate on its tools, not a wall.

export interface ScreenBrowserSites {
    readonly get: () => Promise<ScreenBrowserAccess>;
    // The owner's whole choice; each kept site keeps when it was first allowed. Answers what was stored.
    readonly set: (write: ScreenBrowserAccessWrite, now?: Date) => Promise<ScreenBrowserAccess>;
    // Told each change, until the returned call.
    readonly watch: (listener: (access: ScreenBrowserAccess) => void) => () => void;
}

const COVERS = { kind: "screen-browser" } as const;

/** Each site once, as screenBrowserSite reads it, in the order given; one already allowed keeps its addedAt. */
const nextAccess = (current: ScreenBrowserAccess, write: ScreenBrowserAccessWrite, now: Date): ScreenBrowserAccess => {
    const added = new Map(current.sites.map((entry) => [entry.site, entry.addedAt]));
    const sites = [...new Set(write.sites.map(screenBrowserSite).filter((site): site is string => site !== undefined))];
    return { paused: write.paused, sites: sites.map((site) => ({ site, addedAt: added.get(site) ?? now.toISOString() })) };
};

export const screenBrowserSites = (ledger: Pick<Grants, "find" | "held" | "change" | "onChange">): ScreenBrowserSites => ({
    get: async () => (await ledger.find(COVERS))?.access ?? NO_SCREEN_BROWSER_ACCESS,
    set: async (write, now = new Date()) => {
        let access: ScreenBrowserAccess = NO_SCREEN_BROWSER_ACCESS;
        await ledger.change((current) => {
            const held = current.find((grant) => grant.kind === COVERS.kind);
            access = nextAccess(held?.access ?? NO_SCREEN_BROWSER_ACCESS, write, now);
            const others = current.filter((grant) => grant !== held);
            return access.paused || access.sites.length > 0 ? [...others, { ...COVERS, id: grantId(COVERS), access, at: now.getTime() }] : others;
        });
        return access;
    },
    watch: (listener) =>
        ledger.onChange((changed) => {
            if (changed.some(({ kind }) => kind === COVERS.kind)) {
                listener(ledger.held(COVERS)?.access ?? NO_SCREEN_BROWSER_ACCESS);
            }
        }),
});
