import { insidePath, page, topPath } from "@intentic/sandbox-contract/app-routes";
import type { LocalBrowserListed, LocalBrowserSandboxApp } from "../../app/environments/localHost";
import { appWindowPath, contactsTabPath, filesTabPath } from "../../lib/routes/windowPaths";
import { type CopyAsk, copyPage } from "../../models/copies/copyFrom";
import { RUN_VIEW_ID } from "../../workbench/views/registry";

// WHERE THE BROWSER SENDS A TAB THE EDITOR DRAWS. Written with no route of its own to read: that page is another document,
// the hosted editor, which goes there itself (router/shellGates.ts `openNamedSandbox`).

/** A sandbox, on the view the one before it was on; the app builds the same one (its browser/editor.rs `path_of`). */
export const sandboxPath = (id: string): string => `/?${new URLSearchParams({ sandbox: id }).toString()}`;

/** Its files, or a folder of them, in the tab they have to themselves. */
export const filesPath = ({ id }: Pick<LocalBrowserListed, `id`>, folder?: string): string => filesTabPath(id, folder);

/** Its contacts, in the tab they have to themselves. */
export const contactsPath = ({ id }: Pick<LocalBrowserListed, `id`>): string => contactsTabPath(id);

const PLACES = [`files`, `contacts`] as const;
/** What of a sandbox has a tab to itself (lib/routes/placeTab.ts). */
export type PlaceWithTab = (typeof PLACES)[number];

/** Which of them the page at `url` is the tab of, whatever it is on there (the app's browser/editor.rs `place_in`). */
export const placeAt = (url: string): PlaceWithTab | undefined => {
    const place = /\/s\/[^/]+\/floating\/([^/]+)/u.exec(URL.parse(url, `http://editor.invalid`)?.pathname ?? ``)?.[1];
    return PLACES.find((each) => each === place);
};

/** Whether `path` is the tab place `place` of sandbox `id`'s has, on anything in it. */
export const isPlaceOf = (path: string, id: string, place: PlaceWithTab): boolean =>
    placeAt(path) === place && path.startsWith(place === `files` ? filesPath({ id }) : contactsPath({ id }));

/** A conversation with its agents, the whole of the view. */
export const chatPath = (id: string): string => insidePath(id, page.chat());

/** An app of sandbox `id`'s, a tab as one opened from inside that sandbox is (workbench/browsers/appTab.ts). */
export const appPath = (id: string, { key, name }: LocalBrowserSandboxApp): string => appWindowPath(id, { app: key, name });

/** Where an app is got for it (features/run/apps/appsRoute.ts). */
export const getAppsPath = (id: string): string => insidePath(id, page.extension(RUN_VIEW_ID, undefined, { query: { get: `apps` } }));

/** Where things of another sandbox are brought into it. */
export const copyPath = (id: string, ask: CopyAsk): string => insidePath(id, copyPage(ask));

/** Where somebody signs in, and is Intentic's from then on, this browser with them. */
export const SIGN_IN_PATH = topPath(`login`);
