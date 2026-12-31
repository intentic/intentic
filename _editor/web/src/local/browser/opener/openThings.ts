import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import type {
    LocalBrowserAct,
    LocalBrowserBeside,
    LocalBrowserFolder,
    LocalBrowserListed,
    LocalBrowserTab,
} from "../../../app/environments/localHost";
import type { OmniboxRow, PlaceCandidate } from "../../../features/browsers/omnibox/rank";
import type { StripTab } from "../../../features/browsers/stripTab";
import type { AppBand, AppOnTab } from "../newTab/tabApps";
import { isRunning } from "../newTab/tabApps";
import type { SiteOnTab } from "../newTab/tabSites";
import { folderIn, folderName, foldersOnTab } from "../newTab/tabFolders";
import { appPath, contactsPath, filesPath, isPlaceOf, placeAt, sandboxPath } from "../sandboxPaths";

/* WHAT THE + HAS TO OPEN, AND WHERE IT GOES (2026-12-27). The + used to put a new tab in front, so the way to something else
   led away from what was being looked at, and to have the two side by side took a second trip: open it, go back, drag its tab
   down. Now it lists over the page what a new tab does, and the press that picks a thing also says where: by itself in a tab,
   or beside what is in front. Pure. */

/** What a thing is known by, off the strip: a tab's mark, or an app's own. */
export type OpenFace = Pick<StripTab, `label` | `icon` | `favicon` | `place`> & { readonly app?: AppMark | undefined };

export type Opens =
    /** A page of the editor's: a sandbox, or an app of one. */
    | { readonly kind: `page`; readonly path: string }
    | { readonly kind: `site`; readonly url: string }
    /** A tab that is open already. */
    | { readonly kind: `tab`; readonly id: number };

export interface OpenThing {
    /** Unique in the panel. */
    readonly id: string;
    readonly face: OpenFace;
    readonly opens: Opens;
    /** The sandbox it is, for what can be done with one beyond opening it. */
    readonly box?: LocalBrowserListed | undefined;
    /** The app it is, of `box`. */
    readonly app?: AppOnTab | undefined;
    /** An app that runs now. */
    readonly running?: boolean | undefined;
    /** What it is in, which its name alone does not say. */
    readonly within?: string | undefined;
    /** One of very many of its kind: listed where its name is typed, and never what Enter does by itself. */
    readonly aside?: true;
}

export interface OpenSection {
    readonly id: string;
    readonly kind: `places` | `apps` | `sandboxes` | `sites`;
    /** Whose apps they are. */
    readonly box?: LocalBrowserListed | undefined;
    readonly things: readonly OpenThing[];
}

const placeOf = ({ name, image }: LocalBrowserListed): NonNullable<StripTab[`place`]> => ({ name, image: image ?? null });

const appThing = (box: LocalBrowserListed, of: AppOnTab): OpenThing => ({
    id: `app:${box.id}:${of.app.key}`,
    face: { label: of.app.name, icon: `box`, app: of.app.mark },
    opens: { kind: `page`, path: appPath(box.id, of.app) },
    box,
    app: of,
    running: isRunning(box, of.app),
});

const boxThing = (box: LocalBrowserListed): OpenThing => ({
    id: `box:${box.id}`,
    face: { label: box.name, icon: `box`, place: placeOf(box) },
    opens: { kind: `page`, path: sandboxPath(box.id) },
    box,
});

export const siteThing = (url: string, label: string, favicon: string | undefined, icon: OpenFace[`icon`] = `globe`): OpenThing => ({
    id: `site:${url}`,
    face: { label, icon, favicon },
    opens: { kind: `site`, url },
});

const folderThing = (own: LocalBrowserListed, folder: LocalBrowserFolder): OpenThing => ({
    id: `folder:${own.id}:${folder.path}`,
    face: { label: folderName(folder), icon: `folder` },
    opens: { kind: `page`, path: filesPath(own, folder.path) },
    within: folderIn(folder),
    ...(folder.pinned === true || folder.often === true ? {} : { aside: true }),
});

const filesThing = (own: LocalBrowserListed, name: string): OpenThing => ({
    id: `files:${own.id}`,
    face: { label: name, icon: `folder-open` },
    opens: { kind: `page`, path: filesPath(own) },
});

const contactsThing = (own: LocalBrowserListed, name: string): OpenThing => ({
    id: `contacts:${own.id}`,
    face: { label: name, icon: `users` },
    opens: { kind: `page`, path: contactsPath(own) },
});

/** What the places on this PC are called. */
export interface PlaceWords {
    readonly files: string;
    readonly downloads: string;
    readonly contacts: string;
}

/** Where this PC's files are, all of them and what was downloaded, whom its person talks with, and the folders they go to. */
export const placeThings = (own: LocalBrowserListed, downloads: string | undefined, words: PlaceWords): readonly OpenThing[] => [
    filesThing(own, words.files),
    ...(downloads === undefined
        ? []
        : [{ ...siteThing(downloads, words.downloads, undefined), face: { label: words.downloads, icon: `download` as const } }]),
    contactsThing(own, words.contacts),
    ...foldersOnTab(own).map((folder) => folderThing(own, folder)),
];

/** Every folder of them, the way to all, and the contacts: what the field finds by name. What was downloaded is found as the
 *  browser's own. */
export const foundThings = (own: LocalBrowserListed, words: Pick<PlaceWords, `files` | `contacts`>): readonly OpenThing[] => [
    filesThing(own, words.files),
    contactsThing(own, words.contacts),
    ...(own.folders ?? []).map((folder) => folderThing(own, folder)),
];

/** In the order a new tab has them: the places on this PC, the apps by the sandbox they are in, the sandboxes, the sites gone to
 *  most. */
export const openSections = (
    bands: readonly AppBand[],
    boxes: readonly LocalBrowserListed[],
    sites: readonly SiteOnTab[],
    iconOf: (url: string) => string | undefined,
    places: readonly OpenThing[] = [],
): readonly OpenSection[] => {
    // One being made cannot be opened yet.
    const there = boxes.filter((box) => box.making === undefined);
    const sections: readonly OpenSection[] = [
        { id: `places`, kind: `places`, things: places },
        ...bands.map(({ box, apps }): OpenSection => ({ id: `apps:${box.id}`, kind: `apps`, box, things: apps.map((app) => appThing(box, app)) })),
        { id: `sandboxes`, kind: `sandboxes`, things: there.map(boxThing) },
        { id: `sites`, kind: `sites`, things: sites.map(({ name, url, icon }) => siteThing(url, name, iconOf(url), icon)) },
    ];
    return sections.filter(({ things }) => things.length > 0);
};

/** The apps, the sandboxes and after them the `places`, as the field finds them by name. */
export const namedThings = (
    sections: readonly OpenSection[],
    places: readonly OpenThing[] = [],
): readonly (PlaceCandidate & { readonly thing: OpenThing })[] =>
    [...sections.filter(({ kind }) => kind === `apps` || kind === `sandboxes`).flatMap(({ things }) => things), ...places].map((thing) => ({
        id: thing.id,
        name: thing.face.label,
        image: thing.box?.image,
        // Under an app's name, whose it is: the same one can be in two. Under a folder's, where.
        ...(thing.app === undefined ? {} : { note: thing.box?.name }),
        ...(thing.within === undefined ? {} : { note: thing.within }),
        ...(thing.aside === undefined ? {} : { aside: thing.aside }),
        thing,
    }));

/** What a row the field found opens; none of what the browser does by itself, and of a sum. */
export const thingOfRow = (row: OmniboxRow, named: ReadonlyMap<string, OpenThing>): OpenThing | undefined => {
    switch (row.kind) {
        case `place`:
            return named.get(row.place.id);
        case `tab`: {
            const { pageId, title, url, favicon } = row.tab;
            return { id: row.id, face: { label: title ?? url, icon: `globe`, favicon }, opens: { kind: `tab`, id: Number(pageId) } };
        }
        case `history`:
            return { ...siteThing(row.url, row.title.map(({ text }) => text).join(``), row.favicon), id: row.id };
        case `address`:
            return { ...siteThing(row.url, row.address.map(({ text }) => text).join(``), undefined), id: row.id };
        case `search`:
        case `keyword`:
        case `suggestion`:
            return { id: row.id, face: { label: row.query, icon: `search` }, opens: { kind: `site`, url: row.url } };
        case `command`:
        case `sum`:
            return undefined;
    }
};

type Front = Pick<LocalBrowserTab, `id` | `url`> | undefined;

/** Whether what is in front is a new tab, which is a place kept for what is opened next: it goes there, and beside nothing. */
export const isKept = (front: Front): boolean => front?.url === ``;

/** What the app is asked for `opens` to stand by itself, or `beside` a tab. */
export const actOf = (opens: Opens, front: Front, beside: LocalBrowserBeside | undefined): LocalBrowserAct => {
    const at = beside === undefined ? {} : { beside };
    switch (opens.kind) {
        case `page`:
            // One that is open is come back to, or brought there.
            return { do: `sandbox`, path: opens.path, ...at };
        case `site`:
            return beside === undefined && front !== undefined && isKept(front)
                ? { do: `navigate`, id: front.id, url: opens.url }
                : { do: `open`, url: opens.url, ...at };
        case `tab`:
            return beside === undefined ? { do: `select`, id: opens.id } : { do: `beside`, id: opens.id, ...beside };
    }
};

/** Whether page `path` is of tab `tab`: the sandbox's own, or the one a place of it has, whatever either is on. */
const isOfTab = (path: string, { drawn, sandbox, url }: LocalBrowserTab): boolean => {
    if (sandbox === undefined || drawn === undefined) {
        return false;
    }
    const place = placeAt(url);
    return drawn === `editor` ? path === sandboxPath(sandbox) : place !== undefined && isPlaceOf(path, sandbox, place);
};

/** Whether `opens` is on screen already, so that there is nothing to put beside it. */
export const isInFront = (opens: Opens, shown: readonly LocalBrowserTab[]): boolean =>
    shown.some((tab) => (opens.kind === `tab` ? tab.id === opens.id : opens.kind === `page` && isOfTab(opens.path, tab)));

const across = (key: string): number => (key === `ArrowRight` ? 1 : key === `ArrowLeft` ? -1 : 0);

/** The thing an arrow goes to from thing `at`, of sections with `counts` things each, `columns` to a line; none is gone to from
 *  -1, where nothing is picked yet. Down a line keeps the column where that line has it, and past the last is the first. Pure. */
export const stepOver = (counts: readonly number[], columns: number, at: number, key: string): number => {
    const lines: number[][] = [];
    let next = 0;
    for (const count of counts) {
        for (let from = 0; from < count; from += columns) {
            lines.push(Array.from({ length: Math.min(columns, count - from) }, (_, nth) => next + from + nth));
        }
        next += count;
    }
    if (next === 0) {
        return -1;
    }
    const line = lines.findIndex((one) => one.includes(at));
    if (line === -1) {
        return key === `ArrowUp` ? next - 1 : 0;
    }
    if (across(key) !== 0) {
        return (at + across(key) + next) % next;
    }
    const to = lines[(line + (key === `ArrowUp` ? -1 : 1) + lines.length) % lines.length] ?? [];
    return to[Math.min(lines[line]?.indexOf(at) ?? 0, to.length - 1)] ?? at;
};
