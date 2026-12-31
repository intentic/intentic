import type { SandboxPageName } from "@intentic/sandbox-contract/app-routes";
import type { NavigationGuardReturn, RouteLocationNormalized } from "vue-router";
import { isPage, pageOf, routeSandbox, routeSegment } from "./links";
import { contactsTabPath, filesTabPath } from "./windowPaths";

// A SANDBOX'S PLACE IN A TAB OF ITS OWN, beside the sandbox's own in Intentic Browser: its files (2026-12-29) and its
// contacts (2026-12-31), each the page it is in the shell without its rail (shell/ShellDesktop.vue), so what is opened from
// Places no longer takes the place of whatever was open in the sandbox. One tab a sandbox for each of them, which every folder
// or conversation opens in (the app's browser/editor.rs `place_in`). The shell is there for what is done from it: a terminal
// in a folder, an agent asked about a file, a call, the dialogs that send one.

type Params = RouteLocationNormalized[`params`];

/** The pages with such a tab: the name of its route, and its address on what the page's own address opens. */
const PLACE_TABS = {
    workspace: { name: `files-tab`, at: (segment: string, params: Params) => filesTabPath(segment, [params[`path`] ?? []].flat().join(`/`)) },
    contacts: { name: `contacts-tab`, at: (segment: string, params: Params) => contactsTabPath(segment, [params[`contact`] ?? []].flat()[0]) },
} as const satisfies Partial<Record<SandboxPageName, { readonly name: string; readonly at: (segment: string, params: Params) => string }>>;

type PlaceName = keyof typeof PLACE_TABS;
export const FILES_TAB = PLACE_TABS.workspace.name;
export const CONTACTS_TAB = PLACE_TABS.contacts.name;

type Named = Pick<RouteLocationNormalized, `name`>;

const placeOf = ({ name }: Named): PlaceName | undefined => ([`workspace`, `contacts`] as const).find((place) => PLACE_TABS[place].name === name);

/** Whether `route` is the tab of a sandbox's files. */
export const isFilesTab = (route: Named): boolean => placeOf(route) === `workspace`;

/** Whether `route` is the tab of any place of a sandbox's. */
export const isPlaceTab = (route: Named): boolean => placeOf(route) !== undefined;

/**
 * Keeps the tab on its place: a folder, a file or a conversation any link leads to is shown there, and any other page of the
 * workspace is handed to `elsewhere`, which is the sandbox's own tab. What is no page of it (signing in) stands where it was
 * asked for.
 */
export const keepsPlaceTab =
    (elsewhere: (path: string) => void) =>
    (to: RouteLocationNormalized, from: RouteLocationNormalized): NavigationGuardReturn => {
        const place = placeOf(from);
        if (place === undefined || placeOf(to) === place || pageOf(to) === undefined) {
            return true;
        }
        const segment = routeSegment(to);
        if (isPage(to, place) && !isPlaceTab(to) && segment !== undefined && routeSandbox(to) === routeSandbox(from)) {
            return { path: PLACE_TABS[place].at(segment, to.params), query: to.query, hash: to.hash };
        }
        elsewhere(to.fullPath);
        return false;
    };
