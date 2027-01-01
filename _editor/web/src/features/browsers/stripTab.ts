import type { BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { IconName } from "@intentic/ui";

// One tab of the Browsers strip, whatever it is of: a web page of one of the open windows, or one of the reader's pins (a
// live app, the desktop, a window on it). What kind of thing a tab is shows in its glyph and the glyph's colour, never in
// words beside the title: a tab's width is the title's.
export interface StripTab {
    // Unique within the strip; what `pick` and `close` hand back.
    readonly id: string;
    readonly label: string;
    // The hover's second line: an address, or a state worth a sentence.
    readonly note?: string | undefined;
    readonly icon: IconName;
    // The site's own icon, a data: URL the sandbox fetched (so drawing it asks nothing of the site); drawn in place of
    // the glyph while the tab rests. A tab that turns and has one shows it until the wait is worth a word.
    readonly favicon?: string | undefined;
    // Whether the tab is playing sound, or has had it muted: a speaker after the title that mutes and unmutes it.
    readonly sound?: `playing` | `muted` | undefined;
    // Its window's picture is being recorded and this is the tab in front, what the recording shows: a red dot after
    // the title.
    readonly recording?: boolean | undefined;
    // An agent opened it, and works in it: a small mark after the title.
    readonly agent?: boolean | undefined;
    // What the glyph says, for a reader who cannot see it: spoken after the title, never drawn.
    readonly kind?: string | undefined;
    // A colour for the glyph, where the kind has a state to show (a live app running, starting, stopped).
    readonly tint?: string | undefined;
    // The glyph turns while the tab is on its way (an app starting, a page loading).
    readonly spin?: boolean | undefined;
    // It can be closed: by a middle press anywhere on it, and by its × where it has one (not `compact`).
    readonly closable: boolean;
    // It can be dragged along its own run (one window's pages), and has a menu of its own on a right-click.
    readonly movable?: boolean | undefined;
    // Pins sit before the web pages, set off by a hairline; the strip draws the seam where the group changes.
    readonly pinned: boolean;
    // Among them only for being side by side with one: by itself it is among the others.
    readonly pinnedBeside?: boolean | undefined;
    // Whether the reader has pinned it themselves, where that is theirs to turn: pressed twice, it goes the other way.
    readonly pin?: `on` | `off` | undefined;
    // Drawn as its icon alone, as a browser draws the tabs a person pinned. It has no ×, which would take most of it from the
    // press that goes to it.
    readonly compact?: boolean | undefined;
    // The logo of the sandbox whose own page it is, drawn in place of the glyph: where the thing in it runs.
    readonly place?: { readonly name: string; readonly image: string | null } | undefined;
    // The account its page is signed in with, where that is another than the reader's usual one: its letter on its colour after
    // the icon, and in the note.
    readonly account?: StripAccount | undefined;
    // What stood over its page is folded into it, on the tab in front: a press puts that out, and away again. What came to it
    // unseen, in a word.
    readonly folded?: { readonly open: boolean; readonly news?: string | undefined } | undefined;
    // How much in it waits for the reader, on a tab that is not in front: a small count after the title.
    readonly waiting?: { readonly count: number; readonly note: string } | undefined;
    // It is another window's still, held over this one, and comes here when it is let go.
    readonly arriving?: boolean | undefined;
    // Tabs of the same one, next to each other, are shown side by side, and stand on the strip as one.
    readonly split?: string | undefined;
    // The window a web page lives in, when the strip names whose tabs are whose: its tabs run together behind one label.
    readonly group?: StripGroup | undefined;
    // What the strip knows the tab by across renders, when not its id: a tab that arrives in the place of the one drawn
    // while it was on its way takes that one's, so it is the same tab filled in rather than one folding away as another
    // grows in beside it.
    readonly key?: string | undefined;
}

export interface StripAccount {
    readonly name: string;
    // A letter or two, which no other account's is.
    readonly mark: string;
    readonly hue: number;
}

// One window's run of tabs on the strip: the mark before its first tab, which says whose window it is and puts it in
// front. Every window's pages are on the strip at once, so opening a tab in one never makes another's disappear.
export interface StripGroup {
    // Stable for the life of the window; what `pickGroup` hands back.
    readonly id: string;
    // Whose window, in full: said on hover and to a screen reader, never drawn on the strip, where a name ran longer than
    // the tabs it stood over.
    readonly label: string;
    // The hover's second line: who has the window now, its account, how many tabs.
    readonly note?: string | undefined;
    // What the strip draws for the window: a glyph (the person's own, an agent known by no name) or one letter.
    readonly mark: GroupMark;
    // A state worth a glance, as a dot's colour: asking for help, or an agent at work in it. None for a window simply
    // open, which is most of them, so the strip stays quiet until something wants the reader.
    readonly dot?: string | undefined;
    // The window whose page is in front.
    readonly current: boolean;
}

export type GroupMark = { readonly kind: `icon`; readonly icon: IconName } | { readonly kind: `initial`; readonly letter: string };

// A name's first letter or digit, upper-cased, skipping the punctuation and emoji a conversation's title may open with;
// undefined for a name with none.
export const initialOf = (name: string): string | undefined => [...name].find((char) => /[\p{L}\p{N}]/u.test(char))?.toLocaleUpperCase();

// What the strip draws, in order: every tab, and before the first tab of a labelled window, that window's mark. Where
// one run ends and the next begins (the pins and the web pages, one window and the next) a hairline sets them apart,
// drawn on whatever starts the new run.
export type StripItem =
    | { readonly kind: `label`; readonly key: string; readonly group: StripGroup; readonly seam: boolean }
    | { readonly kind: `tab`; readonly key: string; readonly tab: StripTab; readonly seam: boolean };

export const stripItems = (tabs: readonly StripTab[]): StripItem[] =>
    tabs.flatMap((tab, index): StripItem[] => {
        const before = tabs[index - 1];
        const seam = before !== undefined && (before.pinned !== tab.pinned || before.group?.id !== tab.group?.id);
        if (tab.group === undefined || tab.group.id === before?.group?.id) {
            return [{ kind: `tab`, key: tab.key ?? tab.id, tab, seam }];
        }
        return [
            { kind: `label`, key: `group:${tab.group.id}`, group: tab.group, seam },
            { kind: `tab`, key: tab.key ?? tab.id, tab, seam: false },
        ];
    });

// A web page's tab as a browser's own strip draws it between two addresses, which the picture (the page alone) cannot
// show: turning while it is on its way, a warning on the error page with why on hover, the globe at rest. A daemon from
// before those fields says none of this, and the tab rests as it always did (2026-11-18: a click that sent a page to a
// host that never answered looked like a click that did nothing).
// At rest, the site's own icon stands in for the globe where the sandbox could fetch one (2026-11-19), and a tab
// playing sound or muted says so after its title.
export const pageTabLook = (page: BrowserPage): Pick<StripTab, `note` | `icon` | `spin` | `tint` | `favicon` | `sound`> => {
    const note = page.url === `` ? undefined : page.error === undefined ? page.url : `${page.url} · ${page.error}`;
    const sound = page.muted === true ? `muted` : page.audible === true ? `playing` : undefined;
    if (page.loading === true) {
        return { note, icon: `spinner`, spin: true, sound };
    }
    return page.error === undefined
        ? { note, icon: `globe`, favicon: page.favicon, sound }
        : { note, icon: `exclamation-triangle`, tint: `text-warning`, sound };
};

// The tabs that stand on the strip as one with tab `id`: those it is side by side with, or itself.
export const unitOf = (tabs: readonly StripTab[], id: string | undefined): readonly StripTab[] => {
    const tab = tabs.find((candidate) => candidate.id === id);
    if (tab === undefined) {
        return [];
    }
    return tab.split === undefined ? [tab] : tabs.filter((candidate) => candidate.split === tab.split);
};

// Where in what stands there as one with it a tab is, which its shape goes by; nothing for one by itself.
export const placeInUnit = (tabs: readonly StripTab[], tab: StripTab): `first` | `middle` | `last` | undefined => {
    const unit = unitOf(tabs, tab.id);
    const at = unit.indexOf(tab);
    if (unit.length < 2 || at === -1) {
        return undefined;
    }
    return at === 0 ? `first` : at === unit.length - 1 ? `last` : `middle`;
};

// The tabs one is dragged among, itself one of them: only those of the same run (one window's pages, its pinned ones apart)
// trade places. Dragged `alone`, without the ones it is side by side with, it is among those it would be with by itself.
export const runOf = (tabs: readonly StripTab[], id: string, alone = false): StripTab[] => {
    const tab = tabs.find((candidate) => candidate.id === id);
    if (tab === undefined || tab.movable !== true) {
        return [];
    }
    const isPinned = tab.pinned && !(alone && tab.pinnedBeside === true);
    return tabs.filter(
        (candidate) => candidate === tab || (candidate.movable === true && candidate.pinned === isPinned && candidate.group?.id === tab.group?.id),
    );
};
