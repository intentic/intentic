import "@intentic/testing/dom";
import { createApp, h, nextTick, ref, type Ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

// Pins what the phone's terminal page opens on: what was asked for, else the terminal an agent waits at, the one an
// address names as soon as it is listed, and never a later one under a reader already there.

interface Listed {
    readonly name: string;
    readonly help?: { readonly requestId: string; readonly message: string };
}
const sessions: Ref<readonly Listed[]> = ref([]);
const requested = ref<{ readonly name: string } | undefined>(undefined);
const openFocused = jest.fn((name: string) => {
    requested.value = { name };
});
jest.doMock(`../../models/terminal/terminalsQuery`, () => ({ useTerminalsQuery: () => ({ sessions }) }));
jest.doMock(`../../models/terminal/useTerminalPanel`, () => ({
    globalTerminalSource: {},
    useTerminalPanel: () => ({ requested, surfaced: ref(undefined), openFocused }),
}));
jest.doMock(`../../components/heldPlace`, () => ({ useHeldTerminal: () => ({ open: ref(true), refused: ref(undefined) }) }));
jest.doMock(`./TerminalPanel.vue`, () => ({ default: { props: [`initial`], render: () => null } }));

const { default: MobileTerminal } = await import("./MobileTerminal.vue");

const ask = (name: string, requestId: string): Listed => ({ name, help: { requestId, message: `the code` } });
const stage = async (at: string) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/terminal`, component: MobileTerminal }] });
    await router.push(at);
    const app = createApp({ render: () => h(RouterView) });
    app.use(router);
    app.mount(document.createElement(`div`));
    await nextTick();
    return { app, router };
};
const opened = (): string[] => openFocused.mock.calls.map(([name]) => name);

beforeEach(() => {
    openFocused.mockClear();
    sessions.value = [];
    requested.value = undefined;
});

it(`opens on the terminal an agent waits at, and stays there when another asks`, async () => {
    const { app } = await stage(`/terminal`);
    sessions.value = [{ name: `web-1` }, ask(`agent-1`, `r1`)];
    await nextTick();
    expect(opened()).toEqual([`agent-1`]);
    requested.value = undefined;
    sessions.value = [ask(`agent-2`, `r2`), { name: `web-1` }];
    await nextTick();
    expect(opened()).toEqual([`agent-1`]);
    app.unmount();
});

it(`opens the ask its address names once that is listed, over any other`, async () => {
    sessions.value = [ask(`agent-1`, `r1`)];
    const { app, router } = await stage(`/terminal?help=r2`);
    expect(opened()).toEqual([]);
    sessions.value = [ask(`agent-1`, `r1`), ask(`agent-2`, `r2`)];
    await nextTick();
    expect(opened()).toEqual([`agent-2`]);
    await router.push(`/terminal?help=r1`);
    await nextTick();
    expect(opened()).toEqual([`agent-2`, `agent-1`]);
    app.unmount();
});

it(`leaves a terminal asked for on another page in front of one that waits`, async () => {
    sessions.value = [ask(`agent-1`, `r1`)];
    requested.value = { name: `job-push` };
    const { app } = await stage(`/terminal`);
    expect(opened()).toEqual([]);
    app.unmount();
});
