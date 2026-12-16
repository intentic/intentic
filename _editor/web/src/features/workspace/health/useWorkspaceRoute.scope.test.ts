// Which copy the Workspace shows is workspaceView's to say; the URL only mirrors it. Every "go to the Workspace" link (the
// rail's tile, Go to, a jump row) is a bare address, and the page coming back over one used to read "no copy named" as
// "the shared tree", switching away from the agent's copy the reader had picked while its file stayed open in the tab.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { insidePath, page, SANDBOX_PAGES, SANDBOX_SEGMENT } from "@intentic/sandbox-contract/app-routes";
import { type App, createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { isShared, workspaceView } from "../../../app/workspaceScope";
import { useWorkspaceRoute } from "./useWorkspaceRoute";

const noop = { template: `<div />` };
const makeRouter = (): Router =>
    createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/${SANDBOX_SEGMENT}/:sandbox/${SANDBOX_PAGES.workspace}`, component: noop },
            { path: `/${SANDBOX_SEGMENT}/:sandbox/agents`, component: noop },
        ],
    });
const workspaceAt = (path?: string): string => insidePath(`sb-1`, page.workspace(path));

let app: App | undefined;
const mountPage = (router: Router): void => {
    app = createApp(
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

// Lets the router's replace resolve.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

beforeEach(() => {
    resetSandboxScope();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    workspaceView.value = {};
});

describe(`the Workspace's copy over a bare address`, () => {
    it(`keeps the copy picked before the reader left, and writes it into the URL`, async () => {
        const router = makeRouter();
        // Picked in the scope chip, then the reader went to Agents: the page is gone, the pick is not.
        workspaceView.value = { agent: `c-1` };
        await router.push(`/${SANDBOX_SEGMENT}/sb-1/agents`);
        // Back through the rail's Workspace tile, which names no copy.
        await router.push(workspaceAt());
        mountPage(router);
        await settle();

        expect(workspaceView.value).toEqual({ agent: `c-1` });
        expect(router.currentRoute.value.query).toEqual({ agent: `c-1` });
    });

    it(`keeps a branch the same way, with a jump row's file in the address`, async () => {
        const router = makeRouter();
        workspaceView.value = { repo: `apps/web`, branch: `feature/a` };
        await router.push(workspaceAt(`src/a.ts`));
        mountPage(router);
        await settle();

        expect(workspaceView.value).toEqual({ repo: `apps/web`, branch: `feature/a` });
        expect(router.currentRoute.value.query).toEqual({ repo: `apps/web`, branch: `feature/a` });
        expect(router.currentRoute.value.path).toBe(workspaceAt(`src/a.ts`));
    });

    it(`still lets an address that names a copy win, and follows Back to the shared tree while the page is up`, async () => {
        const router = makeRouter();
        workspaceView.value = { agent: `c-1` };
        await router.push(workspaceAt());
        await router.push({ path: workspaceAt(), query: { agent: `c-2` } });
        mountPage(router);
        await settle();
        expect(workspaceView.value).toEqual({ agent: `c-2` });

        // The bare entry behind it was the shared tree's.
        router.back();
        await settle();
        expect(isShared(workspaceView.value)).toBe(true);
    });
});
