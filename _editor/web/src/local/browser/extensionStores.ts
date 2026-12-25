import type { LocalBrowserExtensionReach, LocalBrowserExtensionStore } from "../../app/environments/localHost";
import { t } from "@intentic/ui/i18n";

// The two stores whose extensions the browser on this computer takes, and what one reaches in a person's words.

export const STORE_URL = {
    chrome: `https://chromewebstore.google.com/`,
    edge: `https://microsoftedge.microsoft.com/addons/`,
} as const satisfies Readonly<Record<LocalBrowserExtensionStore, string>>;

/** One extension of a store's, as its page there names it. */
export interface StoreExtension {
    readonly store: LocalBrowserExtensionStore;
    readonly id: string;
}

const PAGES: readonly (readonly [LocalBrowserExtensionStore, string, RegExp])[] = [
    [`chrome`, `chromewebstore.google.com`, /^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/|$)/],
    [`edge`, `microsoftedge.microsoft.com`, /^\/addons\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/|$)/],
];

/** The extension a store's page is about and has no button for that works here: Chrome's has one unless it is `bare`, Edge's
 *  none in any browser but its own. */
export const extensionAt = (url: string | undefined, bare = false): StoreExtension | undefined => {
    if (url === undefined || !URL.canParse(url)) {
        return undefined;
    }
    const { protocol, hostname, pathname } = new URL(url);
    for (const [store, host, path] of PAGES) {
        const id = protocol === `https:` && hostname === host ? path.exec(pathname)?.[1] : undefined;
        if (id !== undefined && (store === `edge` || bare)) {
            return { store, id };
        }
    }
    return undefined;
};

const NAMED = 3;

const USES: Readonly<Record<string, () => string>> = {
    bookmarks: () => t(`local.browser.reach.bookmarks`),
    clipboardRead: () => t(`local.browser.reach.clipboard`),
    debugger: () => t(`local.browser.reach.debugger`),
    downloads: () => t(`local.browser.reach.downloads`),
    geolocation: () => t(`local.browser.reach.location`),
    history: () => t(`local.browser.reach.history`),
    management: () => t(`local.browser.reach.management`),
    nativeMessaging: () => t(`local.browser.reach.programs`),
    proxy: () => t(`local.browser.reach.proxy`),
    tabs: () => t(`local.browser.reach.tabs`),
};

/** What it reaches, a line each, the widest first; none for one that reaches nothing of the person's. */
export const reachWords = ({ everySite, sites, uses }: LocalBrowserExtensionReach): readonly string[] => {
    const more = sites.length - NAMED;
    const named = more > 0 ? [...sites.slice(0, NAMED), `+${more}`] : sites;
    return [
        ...(everySite ? [t(`local.browser.reach.everySite`)] : sites.length > 0 ? [t(`local.browser.reach.sites`, { sites: named.join(`, `) })] : []),
        // The history says it all of the tabs too.
        ...uses.filter((one) => one !== `tabs` || !uses.includes(`history`)).flatMap((one) => USES[one]?.() ?? []),
    ];
};
