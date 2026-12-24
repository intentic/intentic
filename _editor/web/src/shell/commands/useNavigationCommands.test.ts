import "@intentic/testing/dom";
import { homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { readRoutesOf } from "../../lib/routes/links";
import { registerView } from "../../workbench/views/registry";
import { startAppI18n } from "../../app/i18n";
import { commands } from "../../workbench/commands/useCommands";
import { useNavigationCommands } from "./useNavigationCommands";

// Pins the promise this composable exists for: everywhere the shell can take you is reachable by name, derived from
// the same tables the rail and the hubs draw, and nothing is offered that the surface would bounce the reader off.

// The section tables name themselves through `t`, so without the app's own catalog every title below is the raw key.
// main.ts awaits this before mounting; so does this file, for the same reason.
await startAppI18n();

// Read inside the mock factories, so a test can set the grant and the plan before mounting.
const state = { canShip: true, planOffered: true };

jest.doMock(`../../models/extensions/usePanels`, () => {
    return {
        usePanels: () => ({
            panels: ref([]),
            allPanels: ref([]),
            isLoading: ref(false),
            loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }),
        }),
    };
});
jest.doMock(`../../models/capabilities/useCapabilities`, () => {
    return {
        useCapabilities: () => ({ capabilities: ref([]), loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }) }),
    };
});
jest.doMock(`../../client/sandbox/useTier`, () => {
    return { useTier: () => ({ canShip: ref(state.canShip), isGuest: ref(false), homeOnly: ref(false) }) };
});
jest.doMock(`../../models/hosted-plan/useHostedPlan`, () => {
    return { useHostedPlan: () => ({ offered: ref(state.planOffered) }) };
});
const requestAddSandbox = jest.fn();
jest.doMock(`../../models/sandbox/addSandbox`, () => ({ useRequestAddSandbox: () => requestAddSandbox }));

// Only used inside handlers (router.push), so one catch-all route covers the whole dependency.
const catchAll = (): Router => createRouter({ history: createMemoryHistory(), routes: [{ path: `/:all(.*)*`, component: { render: () => null } }] });

const mountShell = (router: Router = catchAll()): { unmount: () => void } => {
    const app = createApp({
        setup() {
            useNavigationCommands();
            return () => h(`div`);
        },
    });
    app.use(router);
    app.mount(document.createElement(`div`));
    return app;
};

const ids = (): readonly string[] => commands.value.map((entry) => entry.command);

afterEach(() => {
    state.canShip = true;
    state.planOffered = true;
    requestAddSandbox.mockClear();
});

it(`withholds what this reader's grant and plan would bounce them off`, () => {
    state.canShip = false;
    state.planOffered = false;
    const app = mountShell();

    // The sandbox hub hides these rows below maintainer, and Billing until a plan is sold; an offered command would
    // land on a section that redirects away.
    expect(ids()).not.toContain(`view.sandbox.secrets`);
    expect(ids()).not.toContain(`view.sandbox.devices`);
    // The daemon opens the sandbox's desktop to a maintainer only.
    expect(ids()).not.toContain(`view.desktop`);
    expect(ids()).not.toContain(`view.settings.billing`);
    // Everything ungated is still there.
    expect(ids()).toContain(`view.sandbox.overview`);
    expect(ids()).toContain(`view.settings.profile`);
    app.unmount();
});

it(`follows an extension onto the sandbox hub`, () => {
    // A `sandbox`-surface view is a hub section, not a rail tile: it earns a "Sandbox: …" destination like a built-in.
    const view = registerView(`ext-logs`, {
        id: `logs`,
        label: `Logs`,
        surface: `sandbox`,
        detect: () => [{ key: `logs`, title: `Logs`, icon: `file` }],
        view: async () => ({}) as never,
    });
    const app = mountShell();

    expect(commands.value.find((entry) => entry.command === `view.sandbox.logs`)).toMatchObject({ category: `Sandbox`, title: `Logs` });
    app.unmount();
    view.dispose();
});

it(`releases every command when the shell goes away`, () => {
    const app = mountShell();
    expect(ids().length).toBeGreaterThan(10);

    app.unmount();
    expect(commands.value).toHaveLength(0);
});

it(`goes to its page in the frame the reader is in when it runs, and is not registered again on every navigation`, async () => {
    const shown = { render: () => null };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/s/:sandbox/:rest(.*)*`, meta: { frame: `inside` }, component: shown },
            { path: `/home/:sandbox/:rest(.*)*`, meta: { frame: `home` }, component: shown },
        ],
    });
    readRoutesOf(router);
    await router.push(insidePath(`a1b2c3d4e5f6`, page.agents()));
    const app = mountShell(router);
    const workspace = commands.value.find((entry) => entry.command === `view.workspace`);

    await router.push(homePath(`a1b2c3d4e5f6`, page.agents()));
    await nextTick();
    expect(commands.value.find((entry) => entry.command === `view.workspace`)).toBe(workspace);
    await workspace?.handler();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(router.currentRoute.value.fullPath).toBe(homePath(`a1b2c3d4e5f6`, page.workspace()));
    app.unmount();
});
