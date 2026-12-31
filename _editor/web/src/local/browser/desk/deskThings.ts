import type { IconName } from "@intentic/ui";
import type { LocalBrowserListed, LocalBrowserRoster } from "../../../app/environments/localHost";
import { type AppOnTab, appBands, isRunning, likeOf, ownOf } from "../newTab/tabApps";
import { folderName, foldersOnTab } from "../newTab/tabFolders";
import type { SiteOnTab } from "../newTab/tabSites";
import type { Opens } from "../opener/openThings";
import { appPath, contactsPath, copyPath, filesPath, getAppsPath, sandboxPath } from "../sandboxPaths";

/* WHAT STANDS UNDER THE ASSISTANT, on Intentic OS's desktop and wherever Super+Space has it (2026-12-31): one row of what the
   person opens, in an order that stays, so that a hand finds a thing where it was. What runs first does not come first here, as it
   does under the +: a row that turns with every app that starts is one to read again each time.
   Everything else is behind the last of it, which is the +, or is typed: its name lights it up in the place of that last one.
   Pure. */

export interface DeskThing {
    readonly id: string;
    readonly name: string;
    /** An app, and the sandbox it is in. */
    readonly app?: { readonly of: AppOnTab; readonly box: LocalBrowserListed; readonly running: boolean };
    readonly icon?: IconName;
    /** A website, by its own picture where that is known. */
    readonly site?: string;
    /** Where it is, for a name that does not say. */
    readonly whole?: string;
    readonly opens: Opens | { readonly kind: `settings` | `passwords` };
    /** Found by its name alone. */
    readonly aside?: true;
}

export interface DeskWords {
    readonly files: string;
    readonly downloads: string;
    readonly contacts: string;
    readonly settings: string;
    readonly passwords: string;
    readonly getApps: string;
    readonly copyFrom: (name: string) => string;
}

const page = (path: string): Opens => ({ kind: `page`, path });

const appsOf = (boxes: readonly LocalBrowserListed[]): readonly DeskThing[] =>
    appBands(boxes, `asListed`).flatMap(({ box, apps }) =>
        apps.map((of) => ({
            id: `app:${box.id}:${of.app.key}`,
            name: of.app.name,
            app: { of, box, running: isRunning(box, of.app) },
            opens: page(appPath(box.id, of.app)),
        })),
    );

/** The way to a first app: to get one, or to have those of the sandbox the person uses. */
const firstApps = (own: LocalBrowserListed, boxes: readonly LocalBrowserListed[], words: DeskWords): readonly DeskThing[] => {
    const like = likeOf(boxes);
    return [
        { id: `getApps`, name: words.getApps, icon: `box-plus`, opens: page(getAppsPath(own.id)) },
        ...(like === undefined
            ? []
            : [{ id: `copy`, name: words.copyFrom(like.name), icon: `copy` as const, opens: page(copyPath(own.id, { from: like.id })) }]),
    ];
};

/** All there is, in the order it stands in. `sites` are for a PC with no app on it yet. */
export const deskThings = (roster: LocalBrowserRoster | undefined, sites: readonly SiteOnTab[], words: DeskWords): readonly DeskThing[] => {
    const boxes = roster?.sandboxes ?? [];
    const own = ownOf(boxes);
    const there = own?.making === undefined ? own : undefined;
    const apps = appsOf(boxes);
    const settings: DeskThing = { id: `settings`, name: words.settings, icon: `cog`, opens: { kind: `settings` } };
    const downloads = roster?.downloads;
    return [
        ...apps,
        ...(there !== undefined && !apps.some(({ app }) => app?.box === there) ? firstApps(there, boxes, words) : []),
        ...(there === undefined ? [] : [{ id: `files`, name: words.files, icon: `folder-open` as const, opens: page(filesPath(there)) }]),
        ...(downloads === undefined
            ? []
            : [{ id: `downloads`, name: words.downloads, icon: `download` as const, opens: { kind: `site` as const, url: downloads } }]),
        ...(there === undefined
            ? [settings]
            : [
                  { id: `contacts`, name: words.contacts, icon: `users` as const, opens: page(contactsPath(there)) },
                  ...foldersOnTab(there).map((folder) => ({
                      id: `folder:${folder.path}`,
                      name: folderName(folder),
                      icon: `folder` as const,
                      whole: folder.path,
                      opens: page(filesPath(there, folder.path)),
                  })),
              ]),
        ...(apps.length > 0
            ? []
            : sites.map(({ url, name, title, icon }) => ({
                  id: `site:${url}`,
                  name,
                  site: url,
                  icon: icon ?? (`globe` as const),
                  ...(title === undefined ? {} : { whole: title }),
                  opens: { kind: `site` as const, url },
              }))),
        ...(there === undefined ? [] : [{ ...settings, aside: true as const }]),
        { id: `passwords`, name: words.passwords, icon: `key`, opens: { kind: `passwords` }, aside: true },
        ...boxes
            .filter(({ making }) => making === undefined)
            .map((box) => ({ id: `box:${box.id}`, name: box.name, icon: `box` as const, opens: page(sandboxPath(box.id)), aside: true as const })),
    ];
};

/** What a hand looks for in the same place every day, and never goes for want of room. */
const KEPT: readonly string[] = [`files`, `downloads`, `settings`];
/** As many as are taken in at a glance, the way to the rest among them. */
export const MOST = 9;

/** The ones that stand there, where there is room for `fits`, one of which is the way to the rest. */
export const deskRow = (things: readonly DeskThing[], fits: number): readonly DeskThing[] => {
    const seen = things.filter(({ aside }) => aside !== true);
    const isKept = ({ id }: DeskThing): boolean => KEPT.includes(id);
    const most = Math.max(Math.min(fits, MOST) - 1, 1);
    const stands = new Set([...seen.filter(isKept), ...seen.filter((thing) => !isKept(thing))].slice(0, most));
    return seen.filter((thing) => stands.has(thing));
};

/** Fewer letters than this are the start of anything. */
const FEWEST = 2;

/** The thing whose name `typed` is, or begins, or of which it begins a word, in that order. */
export const namedBy = (things: readonly DeskThing[], typed: string): DeskThing | undefined => {
    const text = typed.trim().toLocaleLowerCase();
    if (text.length < FEWEST) {
        return undefined;
    }
    const names = things.map((thing) => ({ thing, name: thing.name.toLocaleLowerCase() }));
    const found =
        names.find(({ name }) => name === text) ??
        names.find(({ name }) => name.startsWith(text)) ??
        names.find(({ name }) => name.split(/[\s\-_/.]+/u).some((word) => word.startsWith(text)));
    return found?.thing;
};
