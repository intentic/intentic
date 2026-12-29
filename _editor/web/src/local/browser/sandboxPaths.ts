import { insidePath, page, topPath } from "@intentic/sandbox-contract/app-routes";
import type { LocalBrowserListed, LocalBrowserSandboxApp } from "../../app/environments/localHost";
import { appWindowPath, filesTabPath } from "../../lib/routes/windowPaths";
import { type CopyAsk, copyPage } from "../../models/copies/copyFrom";
import { RUN_VIEW_ID } from "../../workbench/views/registry";

// WHERE THE BROWSER SENDS A TAB THE EDITOR DRAWS. Written with no route of its own to read: that page is another document,
// the hosted editor, which goes there itself (router/shellGates.ts `openNamedSandbox`).

/** A sandbox, on the view the one before it was on; the app builds the same one (its browser/editor.rs `path_of`). */
export const sandboxPath = (id: string): string => `/?${new URLSearchParams({ sandbox: id }).toString()}`;

/** Its files, or a folder of them, in the tab they have to themselves; in the sandbox's own where no page of it knows that one. */
export const filesPath = ({ id, folders }: Pick<LocalBrowserListed, `id` | `folders`>, folder?: string): string =>
    folders === undefined ? insidePath(id, page.workspace(folder)) : filesTabPath(id, folder);

/** Whether the page at `url` is that tab's (the app's browser/editor.rs `is_files`). */
export const isFilesAddress = (url: string): boolean =>
    /\/s\/[^/]+\/floating\/files(?:\/|$)/u.test(URL.parse(url, `http://editor.invalid`)?.pathname ?? ``);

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
