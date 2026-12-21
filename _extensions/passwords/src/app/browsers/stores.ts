import { t } from "../../i18n.js";
import type { PasswordItem, PasswordStore, SourceStatus } from "../port.js";

// WHAT THE APP SAYS OF THE BROWSERS HERE, as functions of what the port said: a store's button, the first run's "Found 89
// passwords in Brave", whether Attention offers to bring them in (and what this computer remembers of the offer hidden),
// and the extension's state in each browser. No Vue.

/** A store as a person tells it from the others: `Brave`, or `Brave (Work)` where Brave has more than one. */
export const storeName = (store: PasswordStore, all: readonly PasswordStore[]): string =>
    all.filter((other) => other.browser === store.browser).length > 1 ? t(`app.bringIn.profile`, { browser: store.browser, profile: store.profile }) : store.browser;

/** The button: "Bring in 89 passwords from Brave", "Bring in 12 new passwords from Brave" once some are here. */
export const bringInLabel = (store: PasswordStore, all: readonly PasswordStore[]): string => {
    const browser = storeName(store, all);
    if (store.logins === undefined) {
        return t(`app.bringIn.uncounted`, { browser });
    }
    if (store.missing !== undefined && store.missing > 0 && store.missing < store.logins) {
        return t(`app.bringIn.new`, { count: store.missing, browser }, store.missing);
    }
    return t(`app.bringIn.button`, { count: store.logins, browser }, store.logins);
};

/** Every one of its passwords is in Passwords already: the store says so and offers to bring them in again, quietly. */
export const allHere = (store: PasswordStore): boolean => store.missing === 0 && (store.logins ?? 0) > 0;

/** The first run's lead: "Found 89 passwords in Brave", "… in Brave and Firefox"; undefined where nothing was counted. */
export const foundLine = (stores: readonly PasswordStore[]): string | undefined => {
    const counted = stores.filter((store) => (store.logins ?? 0) > 0);
    const browsers = [...new Set(counted.map((store) => store.browser))];
    const count = counted.reduce((sum, store) => sum + (store.logins ?? 0), 0);
    const [first, second] = browsers;
    if (first === undefined) {
        return undefined;
    }
    if (second === undefined) {
        return t(`app.bringIn.found`, { count, browser: first }, count);
    }
    return browsers.length === 2 ? t(`app.bringIn.foundTwo`, { count, first, second }, count) : t(`app.bringIn.foundMany`, { count, first, others: browsers.length - 1 }, count);
};

/** How many each store lacked when Attention's offer was hidden, by store: the offer comes back when one lacks more. */
export type HiddenOffers = Readonly<Record<string, number>>;

/**
 * How many passwords a store has that Passwords lacks, as honestly as is known: counted by place and user where the
 * agent could (a Chromium browser), else all of them while nothing in the vault came from that browser yet.
 */
export const lacking = (store: PasswordStore, items: readonly PasswordItem[]): number => {
    if (store.missing !== undefined) {
        return store.missing;
    }
    const logins = store.logins ?? 0;
    return items.some((item) => item.captured?.via === store.browser) ? 0 : logins;
};

/** The stores Attention offers to bring in: each lacking something, and more than when the offer was last hidden. */
export const storesToBringIn = (stores: readonly PasswordStore[], items: readonly PasswordItem[], hidden: HiddenOffers): PasswordStore[] =>
    stores.filter((store) => {
        const missing = lacking(store, items);
        return missing > 0 && missing > (hidden[store.id] ?? 0);
    });

/** The offer hidden as it stands now: each store remembered with what it lacks. Pure. */
export const hideOffers = (stores: readonly PasswordStore[], items: readonly PasswordItem[], hidden: HiddenOffers) => ({
    ...hidden,
    ...Object.fromEntries(stores.map((store) => [store.id, lacking(store, items)])),
});

export interface BrowserLine {
    readonly text: string;
    readonly tone: `text-success` | `text-warning` | `text-muted`;
}

/**
 * The browser source's state in each browser found here (its `detail`, `Chrome, Brave`) and each the extension spoke
 * from: saving (ready, while the source is off), waiting for the extension's permission, off in the extension, or not connected yet. Empty for any other
 * source, or an agent that names no browser.
 */
export const browserLines = (source: SourceStatus): BrowserLine[] => {
    if (source.source !== `browser`) {
        return [];
    }
    const found = (source.detail ?? ``).split(`,`).map((name) => name.trim()).filter((name) => name !== ``);
    const seen = source.browsers ?? [];
    const names = [...new Set([...found, ...seen.map((browser) => browser.name)])];
    return names.map((browser): BrowserLine => {
        const state = seen.find((candidate) => candidate.name === browser)?.extension;
        // Saving only while the source is on: with it off, the extension is merely ready.
        if (state === `capturing`) {
            return source.on ? { text: t(`app.settings.browserSaving`, { browser }), tone: `text-success` } : { text: t(`app.settings.browserReady`, { browser }), tone: `text-muted` };
        }
        if (state === `needs-permission`) {
            return { text: t(`app.settings.browserPermission`, { browser }), tone: `text-warning` };
        }
        return { text: state === `off` ? t(`app.settings.browserOff`, { browser }) : t(`app.settings.browserNotConnected`, { browser }), tone: `text-muted` };
    });
};

/* THE OFFER HIDDEN, on this computer: each store with what it lacked when Hide was pressed. */
const HIDDEN_KEY = `intentic.passwords.bringInHidden`;

/** What was hidden, each count read as a number and anything else left out; nothing where storage is refused. */
export const readHiddenOffers = (): HiddenOffers => {
    try {
        // allow(primitive-tiers): an extension may not import @intentic/ui/storage, and the app runs in one desktop webview, so this is a fact of this computer
        const stored = Object.entries(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? `{}`) ?? {}).map(([store, count]) => [store, Number(count)] as const);
        return Object.fromEntries(stored.filter(([, count]) => Number.isFinite(count)));
    } catch {
        // allow(silent-catch): storage refused or a value from elsewhere is nothing hidden
        return {};
    }
};

/** Remembers the offer hidden; where storage is refused, it stays hidden for this visit only. */
export const keepHiddenOffers = (hidden: HiddenOffers): void => {
    try {
        // allow(primitive-tiers): an extension may not import @intentic/ui/storage, and the app runs in one desktop webview, so this is a fact of this computer
        localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden));
    } catch {
        // allow(silent-catch): hidden for this visit where the webview keeps nothing
    }
};
