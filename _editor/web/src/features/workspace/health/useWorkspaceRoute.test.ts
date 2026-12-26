import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { insidePath, page, SANDBOX_PAGES, SANDBOX_SEGMENT } from "@intentic/sandbox-contract/app-routes";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type App, createApp, defineComponent, h, nextTick, ref, watch } from "vue";
import { createMemoryHistory, createRouter, type Router, type RouteRecordRaw } from "vue-router";
import { type ViewScope, workspaceView } from "../../../app/workspaceScope";
import { useHome } from "../../../models/workspace/home/useHome";
import { renameOpenPaths, useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { installNavigation } from "../../../workbench/navigation/navigation";
import { useNotifications } from "../../../workbench/notifications/notifications";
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
// The address useWorkspaceRoute writes for a path, as the builders make it (lib/routes/links.ts `here`).
const workspaceAt = (path?: string): string => insidePath(`sb-1`, page.workspace(path));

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
    const settle = async (): Promise<void> => {
        for (let turn = 0; turn < 5; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    };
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

    // The new name was pushed over the old one, so Back spent its first press on a path that is gone.
    it(`keeps a file renamed while open as one entry, and one opened after it as another`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)], src: [file(`src/a.ts`), file(`src/b.ts`)] }));
        await router.push(workspaceAt(`src`));
        await settle();
        await router.push(workspaceAt(`src/a.ts`));
        await settle();
        renameOpenPaths(`src/a.ts`, `src/c.ts`);
        await settle();
        expect(at(router)).toBe(workspaceAt(`src/c.ts`));
        useWorkspaceTabs().openFile(`src/b.ts`);
        await settle();
        expect(at(router)).toBe(workspaceAt(`src/b.ts`));
        router.back();
        await settle();
        expect(at(router)).toBe(workspaceAt(`src/c.ts`));
        router.back();
        await settle();
        expect(at(router)).toBe(workspaceAt(`src`));
    });

    it(`replaces an address naming nothing, rather than stacking the bare one over it`, async () => {
        const router = await start(treeOf({ "": [dir(`src`)], src: [] }));
        await router.push(workspaceAt(`src/gone.ts`));
        await settle();
        useWorkspaceTabs().closeTabIds(new Set([`src/gone.ts`]));
        await settle();
        expect(at(router)).toBe(workspaceAt());
        // The link's own words for it: until 2026-12-26 the folder opened and nothing said why.
        expect(useNotifications().receipt.value?.title).toBe(`gone.ts is no longer here`);
        router.back();
        await settle();
        expect(at(router)).toBe(AWAY);
    });

    it(`says nothing over a file that was there when its address opened and is deleted afterwards`, async () => {
        useNotifications().dismissReceipt();
        const tree = treeOf({ "": [dir(`src`)], src: [file(`src/a.ts`)] });
        const router = await start(tree);
        await router.push(workspaceAt(`src/a.ts`));
        await settle();
        (tree.listingOf(`src`) as WorkspaceTreeEntry[]).length = 0;
        useWorkspaceTabs().closeTabIds(new Set([`src/a.ts`]));
        await settle();
        expect(at(router)).toBe(workspaceAt());
        expect(useNotifications().receipt.value).toBeUndefined();
    });
});
