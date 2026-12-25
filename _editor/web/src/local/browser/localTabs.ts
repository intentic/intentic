import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { LocalBrowserAct, LocalBrowserListed, LocalBrowserNative, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import type { StripTab } from "../../features/browsers/stripTab";
import { type IconName, iconForEntry } from "@intentic/ui";
import { primaryHeld } from "@intentic/ui/keys";

// This computer's tabs, as the app keeps them, said in the words the sandbox browser's own parts draw (its strip, its address
// bar, its tab menu), and the keys a browser answers to while the app's page has the keyboard.

// A file of this computer has no site: its whole address says what one's host does.
export const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host || addressShown(url) : url);

/** An address as the bar shows it: a file's name in its own letters, and still the same file when read back. A site's is
 *  shown as written. */
export const addressShown = (url: string): string => {
    if (!url.startsWith(`file:`)) {
        return url;
    }
    try {
        // Its `%`, `#` and `?` stay written out: read back bare, each would mean something else.
        return url.split(`%25`).map(decodeURI).join(`%25`);
    } catch {
        // allow(silent-catch): a name that is no UTF-8 is shown as it is written.
        return url;
    }
};

/** What a tab of this computer's own files is on, by its address and the name the app gives it; undefined for a site's. */
export const fileIconOf = ({ url, title }: Pick<LocalBrowserTab, `url` | `title`>): IconName | undefined =>
    url.startsWith(`file:`) ? iconForEntry(title ?? ``, url.endsWith(`/`) ? `dir` : `file`) : undefined;

export interface TabWords {
    readonly newTab: string;
    /** A page of the person's own, before it says what it is. */
    readonly intentic: string;
    /** Where what a sandbox's tab shows is run: here, or there and its picture sent. */
    readonly runsHere: string;
    readonly streamed: string;
}

const placeOf = (box: LocalBrowserListed | undefined): StripTab[`place`] =>
    box === undefined ? undefined : { name: box.name, image: box.image ?? null };

// What a tab is of, by its glyph and its second line: a site, or a sandbox (`box`, as the roster has it), by its logo. The
// sandbox itself goes by its own name, with the page of it as the second line; an app of one the other way round.
const madeOf = (tab: LocalBrowserTab, words: TabWords, box: LocalBrowserListed | undefined): Pick<StripTab, `label` | `note` | `icon` | `place`> => {
    if (tab.drawn !== undefined) {
        const icon = tab.loading ? `spinner` : `box`;
        if (tab.drawn === `editor`) {
            return { label: box?.name ?? tab.title ?? words.intentic, note: box === undefined ? undefined : tab.title, icon, place: placeOf(box) };
        }
        const where = box?.here === true ? words.runsHere : words.streamed;
        return { label: tab.title ?? box?.name ?? ``, note: box === undefined ? undefined : `${box.name} · ${where}`, icon, place: placeOf(box) };
    }
    return tab.url === ``
        ? { label: words.newTab, icon: `browsers` }
        : { label: tab.title ?? hostOf(tab.url), note: hostOf(tab.url), icon: tab.loading ? `spinner` : (fileIconOf(tab) ?? `globe`) };
};

export const stripTabOf = (tab: LocalBrowserTab, words: TabWords, box?: LocalBrowserListed): StripTab => ({
    id: String(tab.id),
    ...madeOf(tab, words, box),
    out: tab.window === undefined ? undefined : tab.window.front ? `front` : `apart`,
    favicon: tab.favicon,
    spin: tab.loading,
    agent: tab.agent,
    closable: tab.pinned !== true,
    movable: true,
    pinned: tab.pinned === true,
    compact: tab.pinned === true,
});

/** An app's own window on this computer, among the tabs: brought forward and closed from the strip. */
export const nativeTabOf = (native: LocalBrowserNative, words: Pick<TabWords, `runsHere`>, box?: LocalBrowserListed): StripTab => ({
    id: `native-${native.window}`,
    label: native.name,
    note: box === undefined ? words.runsHere : `${box.name} · ${words.runsHere}`,
    icon: `window-maximize`,
    place: placeOf(box),
    out: native.front ? `front` : `apart`,
    native: true,
    closable: true,
    pinned: false,
});

/** The page in a tab. */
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
// One in a window of its own is no stop on the way along the strip: it is not what the strip's own page can show.
const along =
    (step: number): Answers =>
    ({ tabs: every, active }) => {
        const tabs = every.filter((tab) => tab.window === undefined);
        const at = tabs.findIndex((tab) => tab.id === active);
        return front(at < 0 ? undefined : tabs[(at + step + tabs.length) % tabs.length]);
    };
const show =
    (what: Extract<Pressed, { show: unknown }>[`show`]): Answers =>
    () => ({ show: what });

const reads: Answers = ({ tabs, active }) => {
    const tab = tabs.find(({ id }) => id === active);
    return tab?.readable === true || tab?.reading !== undefined ? { act: { do: `read`, id: tab.id, on: tab.reading === undefined } } : undefined;
};

// `mod` is ⌘ on a Mac and Ctrl elsewhere; shift is told apart only with it or Alt.
const CHORDS: ReadonlyMap<string, Answers> = new Map([
    [`f5`, own(`reload`)],
    [`f6`, show(`address`)],
    [`f9`, reads],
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

/** The chords the app answers while a page has the keyboard (its browser/keys.rs), here while this page has it: all of them,
 *  whatever is in front, since a sandbox keeps its own only while the keyboard is in it. */
export const pressedOf = (event: KeyPress, state: LocalBrowserState): Pressed | undefined => {
    const mod = primaryHeld(event);
    const held = [event.altKey ? `alt+` : ``, mod ? `mod+` : ``, (mod || event.altKey) && event.shiftKey ? `shift+` : ``].join(``);
    return CHORDS.get(`${held}${event.key.toLowerCase()}`)?.(state);
};

/** Which of the person's sandboxes a press asks for, by its place in their list (Alt+1–9, whatever is in front). */
export const sandboxPressed = (event: Pick<KeyboardEvent, `code` | `ctrlKey` | `metaKey` | `shiftKey` | `altKey`>): number | undefined => {
    const digit = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey ? /^Digit([1-9])$/u.exec(event.code)?.[1] : undefined;
    return digit === undefined ? undefined : Number(digit) - 1;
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
