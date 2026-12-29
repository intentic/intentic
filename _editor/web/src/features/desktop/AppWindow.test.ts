import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { computed, h, nextTick, ref } from "vue";
import type { BrowserBarDone, BrowserBarItem } from "../../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { connection, reachable } from "../../client/sandbox/wake/sandboxAway";
import { mounting } from "../../testing/mounting";
import { sandboxIs } from "../../testing/sandboxAnswering";
import { sandboxSummary } from "../../testing/sandboxSummary";

// What an app's own tab tells the app it is drawn in, as it asks for that and what it says when nothing comes of it, and what
// of the app's it has on the browser's bar.

const said: string[] = [];
let opens = `screen`;
let isHere = true;
const DISCORD = { app: `debian:discord`, name: `Discord` };
let query: Readonly<Record<string, string>> = DISCORD;
const replace = jest.fn(async (_to: { readonly query: unknown }) => undefined);
let onBar: readonly BrowserBarItem[] = [];
let press: (done: BrowserBarDone) => void = () => undefined;
const commands = [{ id: `new-window`, label: `New window` }];
const open = jest.fn(async (_asked: { readonly key: string; readonly where?: string; readonly command?: string }) => ({
    window: opens === `browsers` ? `w1` : undefined,
    opens,
}));
jest.doMock(`vue-router`, () => ({ useRoute: () => ({ query }), useRouter: () => ({ replace }) }));
jest.doMock(`../../app/environments/presence/intenticBrowser`, () => ({
    inIntenticBrowser: () => true,
    browserHasBar: () => true,
    browserHasControls: () => true,
    announceBrowserBar: (items: readonly BrowserBarItem[]) => (onBar = items),
    askBrowserBarKeys: () => undefined,
    onBrowserBar: (heard: (done: BrowserBarDone) => void) => {
        press = heard;
        return () => undefined;
    },
}));
jest.doMock(`../run/apps/useNativeApps`, () => ({
    useNativeApps: () => ({ state: computed(() => ({ installed: [{ key: `debian:gimp` }, { key: `debian:discord`, commands }] })) }),
}));
jest.doMock(`../../app/environments/desktop`, () => ({
    awaitAppWindow: (on: boolean) => said.push(`awaits ${on}`),
    closeOwnWindow: () => said.push(`close`),
    desktopVersion: () => `1.2.3`,
}));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: { nativeApps: { open } } }));
// The one the page is of, asleep on a machine of ours, which opening it starts.
const active = ref(sandboxSummary({ id: `box`, name: `Den`, hosted: { region: `arn`, warm: true, canRollBack: false, state: `asleep` } }));
const activeWakeRefused = ref<string>();
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active, activeSandboxId, activeWakeRefused, connection, reachable }),
}));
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
    activeSandboxId.value = `box`;
    said.length = 0;
    [opens, isHere, query] = [`screen`, true, DISCORD];
    open.mockClear();
    replace.mockClear();
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    sandboxIs(`idle`);
    activeSandboxId.value = undefined;
    activeWakeRefused.value = undefined;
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

it(`has the app's own commands on the bar, and opens it with one in a tab of its own`, async () => {
    const strip = jest.spyOn(window, `open`).mockReturnValue(null);
    query = { ...DISCORD, where: `desktop` };
    await shown();
    expect(onBar).toEqual([{ id: `new-window`, label: `New window` }]);
    press({ id: `new-window`, is: `press`, under: undefined });
    const at = new URL(String(strip.mock.calls[0]?.[0]), `https://app.example`);
    expect([at.pathname, Object.fromEntries(at.searchParams)]).toEqual([`/s/box/floating/app`, { ...query, command: `new-window` }]);
    strip.mockRestore();
});

it(`carries a command out once: loaded again, its page has the app itself`, async () => {
    await shown();
    expect(replace).not.toHaveBeenCalled();
    query = { ...DISCORD, command: `new-window` };
    const drawn = await shown();
    expect([open.mock.calls.at(-1)?.[0], replace.mock.calls]).toEqual([{ key: `debian:discord`, command: `new-window` }, [[{ query: DISCORD }]]]);
    // Asked again by the person, it is the same command.
    jest.advanceTimersByTime(30_000);
    await nextTick();
    drawn.querySelector(`button`)?.click();
    await nextTick();
    expect(open.mock.calls.at(-1)?.[0].command).toBe(`new-window`);
});

// The edge's, for a sandbox that sleeps: it was the last word on Steam in a sandbox that was up ten seconds later (2026-12-29).
const silent = (): SandboxHttpError => new SandboxHttpError(502, `Request failed (502).`);

it(`opens an app of a sandbox that sleeps once that is up, and says what it waits for`, async () => {
    // Asleep, it cannot tell that the reader is at its computer.
    isHere = false;
    open.mockRejectedValueOnce(silent());
    const drawn = await shown();
    sandboxIs(`away`);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(open.mock.calls.length).toBe(1);
    expect(drawn.textContent).toContain(`Opening Discord`);
    expect(drawn.textContent).toContain(`Waking Den`);
    isHere = true;
    sandboxIs(`online`);
    await jest.advanceTimersByTimeAsync(0);
    expect(open.mock.calls.at(-1)).toEqual([{ key: `debian:discord` }]);
    expect(said).toEqual([`awaits false`, `awaits true`, `close`]);
});

it(`says that the sandbox is not answering where it never comes, at once where nothing wakes it`, async () => {
    open.mockRejectedValueOnce(silent()).mockRejectedValueOnce(silent());
    sandboxIs(`away`);
    const drawn = await shown();
    await jest.advanceTimersByTimeAsync(4 * 60_000);
    expect(drawn.textContent).toContain(`Den isn't answering`);
    // Asked again by hand, with the month's hours spent.
    open.mockRejectedValueOnce(silent());
    drawn.querySelector(`button`)?.click();
    await jest.advanceTimersByTimeAsync(0);
    expect(drawn.textContent).toContain(`Opening Discord`);
    activeWakeRefused.value = `hours`;
    await jest.advanceTimersByTimeAsync(1_000);
    expect(drawn.textContent).toContain(`Den isn't answering`);
});
