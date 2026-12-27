import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { computed, h, nextTick } from "vue";
import { mounting } from "../../testing/mounting";

// What an app's own tab tells the app it is drawn in, as it asks for that and what it says when nothing comes of it.

const said: string[] = [];
let opens = `screen`;
let isHere = true;
const open = jest.fn(async (_asked: { readonly key: string; readonly where?: string }) => ({
    window: opens === `browsers` ? `w1` : undefined,
    opens,
}));
jest.doMock(`vue-router`, () => ({ useRoute: () => ({ query: { app: `debian:discord`, name: `Discord` } }) }));
jest.doMock(`../../app/environments/desktop`, () => ({
    awaitAppWindow: (on: boolean) => said.push(`awaits ${on}`),
    closeOwnWindow: () => said.push(`close`),
    desktopVersion: () => `1.2.3`,
}));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: { nativeApps: { open } } }));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: computed(() => `box`) }) }));
jest.doMock(`../run/apps/atItsComputer`, () => ({ findAtItsComputer: async () => isHere }));
jest.doMock(`./desktopQuery`, () => ({ useDesktopQuery: () => ({ state: computed(() => undefined) }) }));
jest.doMock(`./DesktopTab.vue`, () => ({ default: { render: () => h(`div`, `the picture`) } }));
const { default: AppWindow } = await import("./AppWindow.vue");

const mount = mounting();
const shown = async (): Promise<HTMLElement> => {
    const drawn = mount(AppWindow, {}, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
    }
    await nextTick();
    return drawn;
};

beforeEach(() => {
    said.length = 0;
    [opens, isHere] = [`screen`, true];
    open.mockClear();
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

it(`has its tab kept for the app's window, and says so before it is done`, async () => {
    const drawn = await shown();
    expect(said).toEqual([`awaits true`, `close`]);
    expect(drawn.textContent).toContain(`Opening Discord`);
});

it(`says that no window came, and asks for the app again`, async () => {
    const drawn = await shown();
    jest.advanceTimersByTime(29_000);
    await nextTick();
    expect(drawn.textContent).not.toContain(`No window came up.`);
    jest.advanceTimersByTime(1_000);
    await nextTick();
    expect(drawn.textContent).toContain(`No window came up.`);
    drawn.querySelector(`button`)?.click();
    await nextTick();
    expect([open.mock.calls.length, drawn.textContent?.includes(`Opening Discord`)]).toEqual([2, true]);
});

it(`waits for no window where it shows the app itself`, async () => {
    // Started here after all, though its computer was asked to.
    opens = `browsers`;
    const drawn = await shown();
    expect([said, drawn.textContent?.includes(`the picture`)]).toEqual([[`awaits true`, `awaits false`], true]);
    // Or somebody's who is at another computer.
    said.length = 0;
    isHere = false;
    await shown();
    expect([said, open.mock.calls.at(-1)]).toEqual([[`awaits false`, `awaits false`], [{ key: `debian:discord`, where: `desktop` }]]);
});
