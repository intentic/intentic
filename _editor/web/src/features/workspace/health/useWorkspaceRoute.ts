import { useDevice } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { sameFileMoved, useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { setProjectScope, withinScope } from "../../../app/projectScope";
import { isShared, sameScope, scopeKey, workspaceView } from "../../../app/workspaceScope";
import { here, page } from "../../../lib/routes/links";
import { type RouteTree, useFolderRoute } from "./folderRoute";
import { queryWithScope, scopeFromQuery } from "./scopeRoute";

// Two-way syncs the open file (and the `?agent` / `?repo&branch` scope) between the URL and the tabs singleton, so reload and
// back/forward work; only file tabs are addressable. `route.params.path` is string[] or "" when bare; writes are the
// workspace page's address in the reader's own frame (links.ts `here`), its query carried as the route holds it.
// Given the tree (the desktop), an address naming a folder shows the folder and stays the address (folderRoute.ts).
export function useWorkspaceRoute(tree?: RouteTree): void {
    const route = useRoute();
    const router = useRouter();
    const { activeTab, activeId } = useWorkspaceTabs();

    // URL <-> scope. workspaceView is the truth and the URL mirrors it: a URL naming a copy wins at mount (a pasted link,
    // a reload, a file opened in an agent's copy), but a bare one, which every "go to the Workspace" link is (the rail's
    // tile, Go to, a jump row), names none and keeps the copy on screen, asserted into the URL below as the open file is.
    // Otherwise coming back from another page dropped to the shared tree under a tab still showing the agent's file.
    // While the page is up the URL is followed, so Back and Forward move between copies. A scope set from outside
    // (e.g. chat) writes back into the URL.
    const urlScope = computed(() => scopeFromQuery(route.query));
    // Only a different scope is written. The URL's is a fresh object on every read, so writing it whenever the page
    // mounted told every watcher of the view that the copy had changed when it had not, and the ones that start over
    // on a switch (the upload queue, the tree's cut/copy) aborted an upload into that copy and emptied the clipboard.
    const followUrl = (): void => {
        if (!sameScope(workspaceView.value, urlScope.value)) {
            workspaceView.value = urlScope.value;
        }
    };
    if (!isShared(urlScope.value)) {
        followUrl();
    }
    watch(() => scopeKey(urlScope.value), followUrl);
    watch(workspaceView, (scope) => {
        if (!sameScope(scope, urlScope.value)) {
            void router.replace({ query: queryWithScope(route.query, scope) });
        }
    });

    const urlPath = computed(() => {
        const path = route.params[`path`];
        // "" is the bare workspace's sentinel; the optional splat is never absent, but indexed access widens it.
        return Array.isArray(path) ? path.join(`/`) : (path ?? ``);
    });
    const activeFilePath = computed(() => (activeTab.value?.kind === `file` ? activeTab.value.path : ``));
    const write = (path: string, how: `push` | `replace`): void => void router[how]({ path: here(page.workspace(path)), query: route.query });

    // The deep link wins over the stored project scope as well as over the singleton: a path outside the open project
    // names a file no scoped tree or home can show, so following one widens to the whole workspace, as a clicked
    // reference does (openFileRef). Called before the tab opens, since the home follows the tab. True when it widened.
    const reach = (path: string): boolean => {
        if (withinScope(path)) {
            return false;
        }
        setProjectScope(undefined);
        return true;
    };
    const folders = useFolderRoute(tree, { urlPath, activeFilePath, write, reach });

    // Reconcile once at mount: a deep link wins; otherwise the singleton's open file is asserted into the URL.
    // Not on a phone, where the URL is the state: a bare workspace address there is the list or its Changes
    // panel, and a file tab restored from storage on a cold load would put the viewer over whichever was asked for.
    // A copy kept over a bare URL rides the same write, or one of its own: two writes in one tick, the second cancels
    // the first.
    const { mobile } = useDevice();
    const keptScope = isShared(urlScope.value) && !isShared(workspaceView.value);
    const mountQuery = keptScope ? queryWithScope(route.query, workspaceView.value) : route.query;
    const assertsFile = urlPath.value === `` && activeFilePath.value !== `` && !mobile.value;
    if (urlPath.value !== ``) {
        if (urlPath.value !== activeFilePath.value) {
            folders.follow(urlPath.value);
        }
    } else if (activeFilePath.value !== ``) {
        if (mobile.value) {
            activeId.value = null;
        } else {
            void router.replace({ path: here(page.workspace(activeFilePath.value)), query: mountQuery });
        }
    }
    if (keptScope && !assertsFile) {
        void router.replace({ query: mountQuery });
    }

    // State -> URL: an active-file change reflects into the path; guards against ping-pong with the watcher below. A file
    // renamed or moved while open takes its old address's place: pushed over it, Back spent a press on a path that is gone.
    watch(activeFilePath, (path, was) => {
        if (path === urlPath.value) {
            return;
        }
        if (was === urlPath.value && sameFileMoved(was, path)) {
            write(path, `replace`);
        } else if (!folders.absorbs(path)) {
            write(path, `push`);
        }
    });

    // URL -> state: deep links, back/forward. Empty path deselects a file tab only; a mobile `?diff=` view survives.
    watch(urlPath, (path) => {
        if (folders.leave(path) || path === activeFilePath.value) {
            return;
        }
        if (path === ``) {
            if (activeTab.value?.kind === `file`) {
                activeId.value = null;
            }
            return;
        }
        folders.follow(path);
    });
}
