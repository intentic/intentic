import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { LocalBrowserAct, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import type { StripTab } from "../../features/browsers/stripTab";
import { primaryHeld } from "@intentic/ui/keys";

// This computer's tabs, as the app keeps them, said in the words the sandbox browser's own parts draw (its strip, its address
// bar, its tab menu), and the keys a browser answers to while the app's page has the keyboard.

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

export const stripTabOf = (tab: LocalBrowserTab, newTab: string): StripTab => ({
    id: String(tab.id),
    label: tab.url === `` ? newTab : (tab.title ?? hostOf(tab.url)),
    note: tab.url === `` ? undefined : hostOf(tab.url),
    icon: tab.loading ? `spinner` : tab.url === `` ? `browsers` : `globe`,
    favicon: tab.favicon,
    spin: tab.loading,
    agent: tab.agent,
    closable: tab.pinned !== true,
    movable: true,
    pinned: tab.pinned === true,
    compact: tab.pinned === true,
});

export const pageOf = (tab: LocalBrowserTab, active: number | null): BrowserPage => ({
    id: String(tab.id),
    url: tab.url,
    active: tab.id === active,
    loading: tab.loading,
    ...(tab.going === undefined ? {} : { navigation: tab.going }),
    canGoBack: tab.back,
    canGoForward: tab.forward,
    ...(tab.title === undefined ? {} : { title: tab.title }),
    ...(tab.favicon === undefined ? {} : { favicon: tab.favicon }),
});

export const closedOf = (tab: LocalBrowserTab): BrowserClosedTab => ({
    id: String(tab.id),
    url: tab.url,
    closedAt: 0,
    ...(tab.title === undefined ? {} : { title: tab.title }),
    ...(tab.favicon === undefined ? {} : { favicon: tab.favicon }),
});

/** What a key asks: something of the app's tabs, or something this page draws itself. */
export type Pressed =
    { readonly act: LocalBrowserAct } | { readonly show: `address` | `history` | `star` | `bookmarksBar` | `dark` | `window` | `privateWindow` };

type KeyPress = Pick<KeyboardEvent, `key` | `ctrlKey` | `metaKey` | `shiftKey` | `altKey`>;

type Answers = (state: LocalBrowserState) => Pressed | undefined;
const own =
    (act: `back` | `forward` | `reload` | `close`): Answers =>
    ({ active }) =>
        active === null ? undefined : { act: { do: act, id: active } };
const front = (tab: LocalBrowserTab | undefined): Pressed | undefined => (tab === undefined ? undefined : { act: { do: `select`, id: tab.id } });
const along =
    (step: number): Answers =>
    ({ tabs, active }) => {
        const at = tabs.findIndex((tab) => tab.id === active);
        return front(at < 0 ? undefined : tabs[(at + step + tabs.length) % tabs.length]);
    };
const show =
    (what: Extract<Pressed, { show: unknown }>[`show`]): Answers =>
    () => ({ show: what });

// `mod` is ⌘ on a Mac and Ctrl elsewhere; shift is told apart only with it or Alt.
const CHORDS: ReadonlyMap<string, Answers> = new Map([
    [`f5`, own(`reload`)],
    [`f6`, show(`address`)],
    [`alt+arrowleft`, own(`back`)],
    [`alt+arrowright`, own(`forward`)],
    [`alt+d`, show(`address`)],
    [`alt+shift+d`, show(`dark`)],
    [`mod+t`, () => ({ act: { do: `open` } })],
    [`mod+n`, show(`window`)],
    [`mod+w`, own(`close`)],
    [`mod+r`, own(`reload`)],
    [`mod+l`, show(`address`)],
    [`mod+h`, show(`history`)],
    [`mod+d`, show(`star`)],
    [`mod+tab`, along(1)],
    [`mod+pagedown`, along(1)],
    [`mod+pageup`, along(-1)],
    [`mod+shift+t`, () => ({ act: { do: `reopen` } })],
    [`mod+shift+n`, show(`privateWindow`)],
    [`mod+shift+tab`, along(-1)],
    [`mod+shift+b`, show(`bookmarksBar`)],
    [`mod+9`, ({ tabs }) => front(tabs.at(-1))],
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((at): [string, Answers] => [`mod+${at + 1}`, ({ tabs }) => front(tabs[at])]),
]);

/** The chords the app answers while a page has the keyboard (its browser/keys.rs), here while this page has it. */
export const pressedOf = (event: KeyPress, state: LocalBrowserState): Pressed | undefined => {
    const mod = primaryHeld(event);
    const held = [event.altKey ? `alt+` : ``, mod ? `mod+` : ``, (mod || event.altKey) && event.shiftKey ? `shift+` : ``].join(``);
    return CHORDS.get(`${held}${event.key.toLowerCase()}`)?.(state);
};

/** Where a tab dragged to `to` among its own kind goes on the whole strip: the pinned ones come first. */
export const placeOnStrip = (tabs: readonly LocalBrowserTab[], id: number, to: number): number =>
    tabs.some((tab) => tab.id === id && tab.pinned === true) ? to : to + tabs.filter((tab) => tab.pinned === true).length;

const FREQUENT = 8;

export interface FrequentSite {
    readonly host: string;
    readonly url: string;
    readonly title: string;
}

/** The sites worth a tile on a new tab: the best page of each, best first. */
export const frequentSites = (entries: readonly { readonly url: string; readonly title?: string | undefined }[]): readonly FrequentSite[] => {
    const sites = new Map<string, FrequentSite>();
    for (const { url, title } of entries) {
        const host = hostOf(url).replace(/^www\./, ``);
        if (!sites.has(host)) {
            sites.set(host, { host, url, title: title ?? host });
        }
        if (sites.size === FREQUENT) {
            break;
        }
    }
    return [...sites.values()];
};
