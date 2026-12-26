import { useDevice } from "@intentic/ui";
import { watch } from "vue";
import { type RouteLocationNormalized, type Router, START_LOCATION } from "vue-router";
import { finishBoot, markBoot } from "../app/perf/boot";
import { pageAsked, pageKept, pageLanded, pageStarted, pageUnseen } from "../app/perf/pageOpen";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { viewLanded, warmView } from "../components/asyncView";
import { loadShellDesktop, loadShellMobile, loadWorkspaceShell } from "../shell/shellChunks";
import { onScreen } from "../workbench/window/onScreen";

// What an opened page is filed under (app/perf/pageOpen.ts): its page, and the section or the view where a page is many.
const pageKey = (to: RouteLocationNormalized): string =>
    [to.meta.page ?? String(to.name ?? to.path), to.params[`ext`], to.params[`tab`]].filter((part) => part !== undefined && part !== ``).join(`/`);

// The start's two router hooks, installed by main.ts before the first navigation.
export const installStartHooks = (router: Router): void => {
    watch(onScreen, (seen) => {
        if (!seen) {
            pageUnseen();
        }
    });
    // THE SHELL'S CHUNKS ARE ASKED FOR WHILE THE GUARDS RUN. A route's components load only once its guards have passed,
    // and the shell then asks for its form factor's chrome, which then asks for the view: three round trips one after
    // another, after the session, the cache restore and the sandbox list had already been waited on. Asked for here, by
    // a global hook (every one of which runs before a route's own guards), they arrive alongside the guards' answers; a
    // dynamic import of the same file shares one fetch, so what lands here is what the route, the shell and asyncView
    // then find. Only on a browser that had a sandbox open (the account's key, gone at sign-out), so a signed-out visit
    // headed for the sign-in page downloads nothing it won't show.
    router.beforeEach((to, from) => {
        if (from !== START_LOCATION && onScreen.value && pageKey(to) !== pageKey(from)) {
            pageAsked(
                pageKey(to),
                to.matched.some((match) => match.components?.[`default`] !== undefined && !viewLanded(match.components[`default`])),
            );
        }
        if (activeSandboxId.value !== undefined && to.matched.some((match) => match.path === `/`)) {
            // a chunk that fails here fails again where it is used, which owns the recovery (loadChunk).
            loadWorkspaceShell().catch(() => undefined);
            const chrome = useDevice().mobile.value ? loadShellMobile() : loadShellDesktop();
            // as above.
            chrome.catch(() => undefined);
            for (const match of to.matched) {
                const view = match.components?.[`default`];
                if (view !== undefined) {
                    warmView(view);
                }
            }
        }
        return true;
    });

    // The start's last router link (app/perf/boot.ts): the first navigation has landed, its guards passed and its
    // route-level chunks loaded. A page outside the shell has drawn by then; one inside it is filed by the view it shows
    // (asyncView).
    router.afterEach((to, from, failure) => {
        if (failure !== undefined) {
            pageKept(pageKey(to));
            return;
        }
        if (from === START_LOCATION) {
            pageStarted(pageKey(to));
        } else {
            pageLanded();
        }
        markBoot(`guards`);
        if (!to.matched.some((match) => match.path === `/`)) {
            finishBoot(String(to.name ?? to.path));
        }
    });
};
