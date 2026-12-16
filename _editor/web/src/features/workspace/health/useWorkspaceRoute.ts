import { useDevice } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { setProjectScope, withinScope } from "../../../app/projectScope";
import { sameScope, scopeKey, workspaceView } from "../../../app/workspaceScope";
import { here, page } from "../../../lib/routes/links";
import { queryWithScope, scopeFromQuery } from "./scopeRoute";

// Two-way syncs the open file (and the `?agent` / `?repo&branch` scope) between the URL and the tabs singleton, so reload and
// back/forward work; only file tabs are addressable. `route.params.path` is string[] or "" when bare; writes are the
// workspace page's address in the reader's own frame (links.ts `here`), its query carried as the route holds it.
export function useWorkspaceRoute(): void {
    const route = useRoute();
    const router = useRouter();
    const { activeTab, activeId, openFile } = useWorkspaceTabs();

    // URL <-> scope; the route wins at mount, but a scope set from outside (e.g. chat) writes back into the URL.
    const urlScope = computed(() => scopeFromQuery(route.query));
    // Only a different scope is written. The URL's is a fresh object on every read, so writing it whenever the page
    // mounted told every watcher of the view that the copy had changed when it had not, and the ones that start over
    // on a switch (the upload queue, the tree's cut/copy) aborted an upload into that copy and emptied the clipboard.
    const followUrl = (): void => {
        if (!sameScope(workspaceView.value, urlScope.value)) {
            workspaceView.value = urlScope.value;
        }
    };
    followUrl();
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

    // The deep link wins over the stored project scope as well as over the singleton: a path outside the open project
    // names a file no scoped tree or home can show, so following one widens to the whole workspace, as a clicked
    // reference does (openFileRef). Called before the tab opens, since the home follows the tab.
    const reach = (path: string): void => {
        if (!withinScope(path)) {
            setProjectScope(undefined);
        }
    };

    // Reconcile once at mount: a deep link wins; otherwise the singleton's open file is asserted into the URL.
    // Not on a phone, where the URL is the state: a bare workspace address there is the list or its Changes
    // panel, and a file tab restored from storage on a cold load would put the viewer over whichever was asked for.
    const { mobile } = useDevice();
    if (urlPath.value !== ``) {
        if (urlPath.value !== activeFilePath.value) {
            reach(urlPath.value);
            openFile(urlPath.value);
        }
    } else if (activeFilePath.value !== ``) {
        if (mobile.value) {
            activeId.value = null;
        } else {
            void router.replace({ path: here(page.workspace(activeFilePath.value)), query: route.query });
        }
    }

    // State -> URL: an active-file change reflects into the path; guards against ping-pong with the watcher below.
    watch(activeFilePath, (path) => {
        if (path === urlPath.value) {
            return;
        }
        void router.push({ path: here(page.workspace(path)), query: route.query });
    });

    // URL -> state: deep links, back/forward. Empty path deselects a file tab only; a mobile `?diff=` view survives.
    watch(urlPath, (path) => {
        if (path === activeFilePath.value) {
            return;
        }
        if (path === ``) {
            if (activeTab.value?.kind === `file`) {
                activeId.value = null;
            }
            return;
        }
        reach(path);
        openFile(path);
    });
}
