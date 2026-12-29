import type { NavigationGuardReturn, RouteLocationNormalized } from "vue-router";
import { isPage, pageOf, routeSandbox, routeSegment } from "./links";
import { filesTabPath } from "./windowPaths";

// A SANDBOX'S FILES IN A TAB OF THEIR OWN (2026-12-29), beside the sandbox's own in Intentic Browser: the Files page in the
// shell without its rail (shell/ShellDesktop.vue), so a folder opened from a new tab no longer takes the place of whatever was
// open in the sandbox. One tab a sandbox, which each folder opens in (the app's browser/editor.rs `is_files`). The shell is
// there for what is done with a file: a terminal in its folder, an agent asked about it, the dialogs that send it.

export const FILES_TAB = `files-tab`;

/** Whether `route` is that tab. */
export const isFilesTab = (route: Pick<RouteLocationNormalized, `name`>): boolean => route.name === FILES_TAB;

/**
 * Keeps the tab on files: a folder or a file any link leads to is shown there, and any other page of the workspace is
 * handed to `elsewhere`, which is the sandbox's own tab. What is no page of it (signing in) stands where it was asked for.
 */
export const keepsFilesTab =
    (elsewhere: (path: string) => void) =>
    (to: RouteLocationNormalized, from: RouteLocationNormalized): NavigationGuardReturn => {
        if (!isFilesTab(from) || isFilesTab(to) || pageOf(to) === undefined) {
            return true;
        }
        const segment = routeSegment(to);
        if (isPage(to, `workspace`) && segment !== undefined && routeSandbox(to) === routeSandbox(from)) {
            return { path: filesTabPath(segment, [to.params[`path`] ?? []].flat().join(`/`)), query: to.query, hash: to.hash };
        }
        elsewhere(to.fullPath);
        return false;
    };
