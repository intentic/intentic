import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { insidePath, page, SANDBOX_PAGES, SANDBOX_SEGMENT } from "@intentic/sandbox-contract/app-routes";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type App, createApp, defineComponent, h, nextTick, ref, watch } from "vue";
import { createMemoryHistory, createRouter, type Router, type RouteRecordRaw } from "vue-router";
import { type ViewScope, workspaceView } from "../../../app/workspaceScope";
import { useHome } from "../../../models/workspace/home/useHome";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { installNavigation } from "../../../workbench/navigation/navigation";
import { queryWithScope, scopeFromQuery } from "./scopeRoute";
import type { RouteTree } from "./folderRoute";
import { useWorkspaceRoute } from "./useWorkspaceRoute";

/* The workspace deep-link route must remain resolvable by Vue Router, at the address the shared table writes for it. */

const noop = { template: `<div />` };
const routes: RouteRecordRaw[] = [
    { path: `/${SANDBOX_SEGMENT}/:sandbox/${SANDBOX_PAGES.workspace}`, name: `inside:workspace`, component: noop },
    { path: `/:pathMatch(.*)*`, redirect: `/` },
];
const makeRouter = () => createRouter({ history: createMemoryHistory(), routes });
const readPath = (params: Record<string, unknown>): string => {
    const path = params[`path`];
    return Array.isArray(path) ? path.join(`/`) : ((path as string | undefined) ?? ``);
};
// The address useWorkspaceRoute writes for a path, as the builders make it (lib/routes/links.ts `here`).
const workspaceAt = (path?: string): string => insidePath(`sb-1`, page.workspace(path));

describe(`workspace splat route`, () => {
    it(`reads a nested file path as joined segments`, () => {
        expect(readPath(makeRouter().resolve(workspaceAt(`src/foo.ts`)).params)).toBe(`src/foo.ts`);
    });

    it(`reads the bare workspace as an empty path (the "no file" sentinel)`, () => {
        expect(readPath(makeRouter().resolve(workspaceAt()).params)).toBe(``);
    });

    it(`writes a file's path with real slashes, not %2F`, () => {
        expect(makeRouter().resolve({ path: workspaceAt(`src/foo.ts`), query: {} }).href).toBe(`/s/sb-1/workspace/src/foo.ts`);
    });

    it(`round-trips a filename with spaces`, () => {
        const router = makeRouter();
        const href = router.resolve({ path: workspaceAt(`my dir/a b.ts`), query: {} }).href;
        expect(href).toBe(`/s/sb-1/workspace/my%20dir/a%20b.ts`);
        expect(readPath(router.resolve(href).params)).toBe(`my dir/a b.ts`);
    });

    it(`writes the bare workspace for an empty path`, () => {
        expect(makeRouter().resolve({ path: workspaceAt(``), query: {} }).href).toBe(`/s/sb-1/workspace`);
    });

    it(`outranks the root catch-all for a nested path`, () => {
        expect(makeRouter().resolve(workspaceAt(`src/foo.ts`)).name).toBe(`inside:workspace`);
    });
});

describe(`the scope the workspace URL carries`, () => {
    it(`reads ?agent= as that conversation's copy, ?repo=&branch= as a branch, and nothing as the shared tree`, () => {
        expect(scopeFromQuery({ agent: `c-1` })).toEqual({ agent: `c-1` });
        expect(scopeFromQuery({ repo: `apps/web`, branch: `feature/login` })).toEqual({ repo: `apps/web`, branch: `feature/login` });
        expect(scopeFromQuery({})).toEqual({});
    });

    it(`takes a branch with no repo as the workspace's own, and ignores a repeated or empty parameter`, () => {
        expect(scopeFromQuery({ branch: `release` })).toEqual({ repo: `root`, branch: `release` });
        expect(scopeFromQuery({ agent: ``, branch: [`a`, `b`] })).toEqual({});
    });

    it(`lets an agent outrank a branch, which the daemon never takes together`, () => {
        expect(scopeFromQuery({ agent: `c-1`, repo: `root`, branch: `x` })).toEqual({ agent: `c-1` });
    });

    it(`writes either shape back in place of the other, keeping every other parameter`, () => {
        expect(queryWithScope({ agent: `c-1`, dir: `src` }, { repo: `root`, branch: `x` })).toEqual({ dir: `src`, repo: `root`, branch: `x` });
        expect(queryWithScope({ repo: `root`, branch: `x`, diff: `a.ts` }, { agent: `c-2` })).toEqual({ diff: `a.ts`, agent: `c-2` });
        expect(queryWithScope({ repo: `root`, branch: `x`, dir: `src` }, {})).toEqual({ dir: `src` });
    });

    it(`round-trips a branch through a real URL, slashes and all`, () => {
        const router = makeRouter();
        const href = router.resolve({ path: workspaceAt(), query: queryWithScope({}, { repo: `apps/web`, branch: `feature/a b` }) }).href;
        expect(scopeFromQuery(router.resolve(href).query)).toEqual({ repo: `apps/web`, branch: `feature/a b` });
    });
});

describe(`the workspace page following its URL's scope`, () => {
    // `?agent=` reads as a fresh object on every mount. Written over the equal scope already shown, it told every
    // watcher of the view that the copy had switched, and the upload queue and the tree's cut/copy started over.
    it(`leaves an equal scope alone when the page mounts again, and follows the URL to another`, async () => {
        resetSandboxScope();
        const router = makeRouter();
        await router.push({ path: workspaceAt(), query: { agent: `c-1` } });
        const mountPage = (): void => {
            const app = createApp(
                defineComponent({
                    setup() {
                        useWorkspaceRoute();
                        return () => h(`div`);
                    },
                }),
            );
            app.use(router);
            app.mount(document.createElement(`div`));
        };
        mountPage();
        const written: ViewScope[] = [];
        const stop = watch(workspaceView, (scope) => written.push(scope), { flush: `sync` });
        mountPage();
        await router.push({ path: workspaceAt(), query: { agent: `c-2` } });
        await nextTick();
        stop();
        expect(written).toEqual([{ agent: `c-2` }]);
    });
});

/* A folder's address once led Back nowhere: it opened as a file tab, the tab closed as soon as its read found nothing,
   and that close pushed the bare address over it, so every Back landed on the folder and was pushed forward again. */
describe(`an address naming a folder`, () => {
    const AWAY = `/${SANDBOX_SEGMENT}/sb-1/agents`;
    const folderRoutes: RouteRecordRaw[] = [{ path: `/${SANDBOX_SEGMENT}/:sandbox/agents`, component: noop }, ...routes];
    const dir = (path: string): WorkspaceTreeEntry => ({ name: path.split(`/`).at(-1) ?? path, path, type: `dir` });
    const file = (path: string): WorkspaceTreeEntry => ({ name: path.split(`/`).at(-1) ?? path, path, type: `file` });
    // A tree holding `listed` folder by folder; `later` is what a folder not yet listed answers when it is asked for.
    const treeOf = (listed: Record<string, readonly WorkspaceTreeEntry[]>, later: Record<string, readonly WorkspaceTreeEntry[]> = {}): RouteTree => {
        const listings = ref(new Map(Object.entries(listed)));
        return {
            entry: (path) => [...listings.value.values()].flat().find((entry) => entry.path === path),
            listingOf: (folder) => listings.value.get(folder),
            hiddenIn: () => 0,
            hasSnapshot: ref(true),
            loadChildren: async (folder) => {
                const answer = later[folder];
                if (answer !== undefined) {
                    listings.value.set(folder, answer);
                }
            },
            lazyLoading: ref(new Set<string>()),
        };
    };
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
    const at = (router: Router): string => router.currentRoute.value.fullPath;

    let app: App | undefined;
    const start = async (tree: RouteTree): Promise<Router> => {
        resetSandboxScope();
        const router = createRouter({ history: createMemoryHistory(), routes: folderRoutes });
        installNavigation(router);
        await router.push(AWAY);
        app = createApp(
            defineComponent({
                setup() {
                    useWorkspaceRoute(tree);
                    return () => h(`div`);
                },
            }),
        );
        app.use(router);
        app.mount(document.createElement(`div`));
        return router;
    };
    afterEach(() => {
        app?.unmount();
        app = undefined;
    });

    it(`shows the folder on the home as its one history entry, so Back returns to the page before`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)], src: [file(`src/a.ts`)] }));
        await router.push(workspaceAt(`src`));
        await settle();
        expect(at(router)).toBe(workspaceAt(`src`));
        expect(useWorkspaceTabs().tabs.value).toEqual([]);
        expect([useHome().homeDir.value, useHome().selected.value]).toEqual([`src`, `src`]);
        router.back();
        await settle();
        expect(at(router)).toBe(AWAY);
    });

    it(`shows the folder over an open file, which stays open and comes back with Back`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)], src: [file(`src/a.ts`)] }));
        await router.push(workspaceAt(`src/a.ts`));
        await settle();
        await router.push(workspaceAt(`src`));
        await settle();
        const { activeTab, tabs } = useWorkspaceTabs();
        expect(at(router)).toBe(workspaceAt(`src`));
        expect(activeTab.value).toBeUndefined();
        expect(tabs.value.map((tab) => tab.id)).toEqual([`src/a.ts`]);
        expect(useHome().homeDir.value).toBe(`src`);
        router.back();
        await settle();
        expect(at(router)).toBe(workspaceAt(`src/a.ts`));
        expect(activeTab.value?.id).toBe(`src/a.ts`);
        router.back();
        await settle();
        expect(at(router)).toBe(AWAY);
    });

    // The walk's budget leaves deep folders unlisted: the address opens as a file until its read comes back empty.
    it(`shows a folder the tree had not listed once its tab closes, still as one entry`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)] }, { src: [dir(`src/deep`)] }));
        await router.push(workspaceAt(`src/deep`));
        await settle();
        const { tabs, closeTabIds } = useWorkspaceTabs();
        expect(tabs.value.map((tab) => tab.id)).toEqual([`src/deep`]);
        closeTabIds(new Set([`src/deep`])); // what FileViewer's `gone` does for a path with nothing to read
        await settle();
        expect(at(router)).toBe(workspaceAt(`src/deep`));
        expect(useHome().homeDir.value).toBe(`src/deep`);
        router.back();
        await settle();
        expect(at(router)).toBe(AWAY);
    });

    it(`replaces an address naming nothing, rather than stacking the bare one over it`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)], src: [] }));
        await router.push(workspaceAt(`src/gone.ts`));
        await settle();
        useWorkspaceTabs().closeTabIds(new Set([`src/gone.ts`]));
        await settle();
        expect(at(router)).toBe(workspaceAt());
        router.back();
        await settle();
        expect(at(router)).toBe(AWAY);
    });
});
