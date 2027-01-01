import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { LocalBrowserAct, LocalBrowserListed, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import type { StripTab } from "../../features/browsers/stripTab";
import { type IconName, iconForEntry } from "@intentic/ui";
import { sectionIcon } from "@intentic/ui/icons";
import { primaryHeld } from "@intentic/ui/keys";
import { placeAt, type PlaceWithTab } from "./sandboxPaths";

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
        // a name that is no UTF-8 is shown as it is written.
        return url;
    }
};

/** What a tab of this computer's own files is on, by its address and the name the app gives it; undefined for a site's. */
export const fileIconOf = ({ url, title }: Pick<LocalBrowserTab, `url` | `title`>): IconName | undefined =>
    url.startsWith(`file:`) ? iconForEntry(title ?? ``, url.endsWith(`/`) ? `dir` : `file`) : undefined;

const PROGRAM_ICONS: Readonly<Record<NonNullable<LocalBrowserTab[`program`]>, IconName>> = { app: `box`, own: `box`, folder: `folder` };
/** What fills a tab that has no page; undefined for one that has. A page of the app's own goes by its glyph on every rail. */
export const programIconOf = ({ program, page = `` }: Pick<LocalBrowserTab, `program` | `page`>): IconName | undefined =>
    program === undefined ? undefined : sectionIcon(program === `own` ? page : ``, PROGRAM_ICONS[program]);

export interface TabWords {
    readonly newTab: string;
    /** A page of the person's own, before it says what it is. */
    readonly intentic: string;
    /** Where what a sandbox's tab shows is run: here, or there and its picture sent. */
    readonly runsHere: string;
    readonly streamed: string;
}

/** A tab of a place of a sandbox's, among the tabs a place and not a second one of the sandbox's: its logo is that one's. */
const PLACE_ICONS: Readonly<Record<PlaceWithTab, IconName>> = { files: `folder`, contacts: `users` };

const placeOf = (box: LocalBrowserListed | undefined): StripTab[`place`] =>
    box === undefined ? undefined : { name: box.name, image: box.image ?? null };

/** Something else is about to be in it: another page loads, or its site brings the next one itself. */
export const isUnderWay = ({ loading, moving }: Pick<LocalBrowserTab, `loading` | `moving`>): boolean => loading || moving === true;

// What a tab is of, by its glyph and its second line: a site, or a sandbox (`box`, as the roster has it), by its logo. The
// sandbox itself goes by its own name, with the page of it as the second line; an app of one the other way round.
const madeOf = (tab: LocalBrowserTab, words: TabWords, box: LocalBrowserListed | undefined): Pick<StripTab, `label` | `note` | `icon` | `place`> => {
    const program = programIconOf(tab);
    if (program !== undefined) {
        const note = tab.program === `app` ? [box?.name, words.runsHere].filter((word) => word !== undefined).join(` · `) : undefined;
        return { label: tab.title ?? box?.name ?? ``, note, icon: program, place: placeOf(box) };
    }
    if (tab.drawn !== undefined) {
        const icon = isUnderWay(tab) ? `spinner` : `box`;
        if (tab.drawn === `editor`) {
            return { label: box?.name ?? tab.title ?? words.intentic, note: box === undefined ? undefined : tab.title, icon, place: placeOf(box) };
        }
        const place = placeAt(tab.url);
        if (place !== undefined) {
            return { label: tab.title ?? box?.name ?? ``, note: box?.name, icon: isUnderWay(tab) ? `spinner` : PLACE_ICONS[place] };
        }
        const where = box?.here === true ? words.runsHere : words.streamed;
        return { label: tab.title ?? box?.name ?? ``, note: box === undefined ? undefined : `${box.name} · ${where}`, icon, place: placeOf(box) };
    }
    return tab.url === ``
        ? { label: words.newTab, icon: `browsers` }
        : { label: tab.title ?? hostOf(tab.url), note: hostOf(tab.url), icon: isUnderWay(tab) ? `spinner` : (fileIconOf(tab) ?? `globe`) };
};

/** The one that stands on the strip as tab `tab` does. `leads`: it is among the pinned ones there, itself pinned or beside one
 *  that is. */
export const stripTabOf = (tab: LocalBrowserTab, words: TabWords, box: LocalBrowserListed | undefined, leads: boolean): StripTab => ({
    id: String(tab.id),
    ...(tab.key === undefined ? {} : { key: String(tab.key) }),
    ...madeOf(tab, words, box),
    split: tab.split === undefined ? undefined : String(tab.split),
    favicon: tab.favicon,
    spin: isUnderWay(tab),
    agent: tab.agent,
    closable: true,
    movable: true,
    // A new tab has nothing to pin, nor has a program's window (the app's browser/tabs.rs `pin`).
    pin: tab.url === `` || tab.program !== undefined ? undefined : tab.pinned === true ? `on` : `off`,
    pinned: leads,
    pinnedBeside: leads && tab.pinned !== true,
    compact: tab.pinned === true,
});

/** The page in a tab. */
export const pageOf = (tab: LocalBrowserTab, active: number | null): BrowserPage => ({
    id: String(tab.id),
    url: tab.url,
    active: tab.id === active,
    loading: tab.loading,
    ...(tab.going === undefined ? {} : { navigation: tab.going }),
    canGoBack: tab.back || tab.returns === true,
    canGoForward: tab.forward,
    ...(tab.title === undefined ? {} : { title: tab.title }),
    ...(tab.favicon === undefined ? {} : { favicon: tab.favicon }),
});

/** A closed tab as it is named to be opened again: with its `account`, which it comes back in. */
export const closedOf = (tab: LocalBrowserTab, account?: string): BrowserClosedTab => ({
    id: String(tab.id),
    url: tab.url,
    closedAt: 0,
    ...(account === undefined ? (tab.title === undefined ? {} : { title: tab.title }) : { title: `${tab.title ?? hostOf(tab.url)} (${account})` }),
    ...(tab.favicon === undefined ? {} : { favicon: tab.favicon }),
});

/** The tab that is the desktop, while that is in front: on Intentic OS a new tab by itself is no tab but a place, which the strip
 *  has a mark of its own for. The app has it only for as long (its browser/tabs.rs). */
export const desktopOf = (state: LocalBrowserState | undefined): LocalBrowserTab | undefined =>
    state?.screen === true && state.private !== true
        ? state.tabs.find((tab) => tab.id === state.active && tab.url === `` && tab.program === undefined && tab.split === undefined)
        : undefined;

/** What stands on the strip. */
export const tabsOnStrip = (state: LocalBrowserState | undefined): readonly LocalBrowserTab[] => {
    const desktop = desktopOf(state);
    return (state?.tabs ?? []).filter((tab) => tab !== desktop);
};

/** Whether there is a page or a document in `tab` to look for words in. */
export const hasWords = (tab: LocalBrowserTab): boolean =>
    tab.url !== `` && tab.drawn === undefined && tab.program === undefined && tab.crashed !== true && tab.trouble === undefined;

/** What a key asks: something of the app's tabs, or something this page draws itself. */
export type Pressed =
    { readonly act: LocalBrowserAct } | { readonly show: `newTab` | `address` | `history` | `dark` | `downloads` | `window` | `privateWindow` };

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

const reads: Answers = ({ tabs, active }) => {
    const tab = tabs.find(({ id }) => id === active);
    return tab?.readable === true || tab?.reading !== undefined ? { act: { do: `read`, id: tab.id, on: tab.reading === undefined } } : undefined;
};

const pins: Answers = ({ tabs, active }) => {
    const tab = tabs.find(({ id }) => id === active);
    return tab === undefined ? undefined : { act: { do: `pin`, id: tab.id, pinned: tab.pinned !== true } };
};

// Words are looked for in a page: a sandbox's tab has a search of its own, and a new tab and a program have none.
const finds =
    (asked: { readonly do: `find` } | { readonly do: `findStep`; readonly back: boolean }): Answers =>
    ({ tabs, active }) => {
        const tab = tabs.find(({ id }) => id === active);
        return tab !== undefined && hasWords(tab) ? { act: { ...asked, id: tab.id } } : undefined;
    };

// `mod` is ⌘ on a Mac and Ctrl elsewhere; shift is told apart only with it or Alt, and with F3.
const CHORDS: ReadonlyMap<string, Answers> = new Map([
    [`f3`, finds({ do: `findStep`, back: false })],
    [`shift+f3`, finds({ do: `findStep`, back: true })],
    [`f5`, own(`reload`)],
    [`f6`, show(`address`)],
    [`f9`, reads],
    [`alt+arrowleft`, own(`back`)],
    [`alt+arrowright`, own(`forward`)],
    [`alt+d`, show(`address`)],
    [`alt+shift+d`, show(`dark`)],
    [`mod+t`, show(`newTab`)],
    [`mod+n`, show(`window`)],
    [`mod+w`, own(`close`)],
    [`mod+r`, own(`reload`)],
    [`mod+l`, show(`address`)],
    [`mod+h`, show(`history`)],
    [`mod+d`, pins],
    [`mod+f`, finds({ do: `find` })],
    [`mod+g`, finds({ do: `findStep`, back: false })],
    [`mod+shift+g`, finds({ do: `findStep`, back: true })],
    [`mod+j`, show(`downloads`)],
    [`mod+tab`, along(1)],
    [`mod+pagedown`, along(1)],
    [`mod+pageup`, along(-1)],
    [`mod+shift+t`, () => ({ act: { do: `reopen` } })],
    [`mod+shift+n`, show(`privateWindow`)],
    [`mod+shift+tab`, along(-1)],
    [`mod+9`, (state) => front(tabsOnStrip(state).at(-1))],
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((at): [string, Answers] => [`mod+${at + 1}`, (state) => front(tabsOnStrip(state)[at])]),
]);

/** The chords the app answers while a page has the keyboard (its browser/keys.rs), here while this page has it: all of them,
 *  whatever is in front, since a sandbox keeps its own only while the keyboard is in it. */
export const pressedOf = (event: KeyPress, state: LocalBrowserState): Pressed | undefined => {
    const mod = primaryHeld(event);
    const key = event.key.toLowerCase();
    const isShifted = event.shiftKey && (mod || event.altKey || key === `f3`);
    const held = [event.altKey ? `alt+` : ``, mod ? `mod+` : ``, isShifted ? `shift+` : ``].join(``);
    return CHORDS.get(`${held}${key}`)?.(state);
};

/** Which of the person's sandboxes a press asks for, by its place in their list (Alt+1–9, whatever is in front). */
export const sandboxPressed = (event: Pick<KeyboardEvent, `code` | `ctrlKey` | `metaKey` | `shiftKey` | `altKey`>): number | undefined => {
    const digit = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey ? /^Digit([1-9])$/u.exec(event.code)?.[1] : undefined;
    return digit === undefined ? undefined : Number(digit) - 1;
};

/** Whether `tab` is among the pinned ones, which are the strip's first: itself pinned, or beside one that is. */
export const isAmongPinned = (tabs: readonly LocalBrowserTab[], tab: LocalBrowserTab): boolean =>
    tab.pinned === true || (tab.split !== undefined && tabs.some((other) => other.split === tab.split && other.pinned === true));

/** Where tab `id`, dragged after `to` of the other tabs of its own kind, goes on the whole strip: how many stand before it there,
 *  with the ones that move along with it left out; pulled out of its split, it goes `alone`, and is pinned only if it itself is. */
export const placeOnStrip = (tabs: readonly LocalBrowserTab[], id: number, to: number, alone = false): number => {
    const moved = tabs.find((tab) => tab.id === id);
    const isPinned = moved !== undefined && (alone ? moved.pinned === true : isAmongPinned(tabs, moved));
    const others = tabs.filter((tab) => tab.id !== id && (alone || moved?.split === undefined || tab.split !== moved.split));
    return isPinned ? to : to + others.filter((tab) => isAmongPinned(tabs, tab)).length;
};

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
