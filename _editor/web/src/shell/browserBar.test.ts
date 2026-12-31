// What a sandbox in a tab of Intentic Browser has on the browser's bar, and what a press there does here.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { BrowserBarDone, BrowserBarItem } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { registerBuiltin } from "../workbench/commands/builtinCommands";

let has = true;
// An app from before the bar had a middle, or one that has it.
let hasControls = false;
const said: (readonly BrowserBarItem[])[] = [];
let tell: (done: BrowserBarDone) => void = () => undefined;
const press = (id: string): void => tell({ id, is: `press`, under: undefined });
jest.doMock(`../app/environments/presence/intenticBrowser`, () => ({
    browserHasBar: () => has,
    inIntenticBrowser: () => true,
    announceBrowserSandbox: () => undefined,
    announceBrowserBar: (items: readonly BrowserBarItem[]) => void said.push(items),
    browserHasControls: () => hasControls,
    askBrowserBarKeys: () => undefined,
    onBrowserBar: (heard: (done: BrowserBarDone) => void) => {
        tell = heard;
        return () => (tell = () => undefined);
    },
}));
const { useBrowserBar } = await import(`./browserBar`);
const { useBarControls } = await import(`../workbench/bar/barControls`);

let app: App | undefined;
const shown = ref(true);
// The shell, with a view in it that sets itself up by `view`.
const shell = async (view: () => void = () => undefined) => {
    const page = { render: () => null };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/s/:sandbox/agents`, name: `agents`, meta: { frame: `inside`, page: `agents` }, component: page },
            { path: `/s/:sandbox/assistant`, name: `assistant`, meta: { frame: `inside`, page: `assistant` }, component: page },
            { path: `/s/:sandbox/settings`, name: `sandboxSettings`, component: page },
        ],
    });
    await router.push(`/s/shop/agents`);
    const held = {
        setup: () => {
            view();
            return () => null;
        },
    };
    app = createApp({
        setup: () => {
            useBrowserBar();
            return () => h(`div`, shown.value ? [h(held)] : []);
        },
    });
    app.use(router);
    await installI18n(app);
    app.mount(document.createElement(`div`));
    await nextTick();
    return router;
};
beforeEach(() => {
    has = true;
    hasControls = false;
    shown.value = true;
    said.length = 0;
    activeSandboxId.value = `shop`;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    activeSandboxId.value = undefined;
});

const last = () => said.at(-1)?.map(({ id, on }) => [id, on === true]);

it(`has the search and the settings there, and takes them down as the page goes`, async () => {
    await shell();
    expect(last()).toEqual([
        [`assistant`, false],
        [`search`, false],
        [`settings`, false],
    ]);
    app?.unmount();
    app = undefined;
    expect(last()).toEqual([]);
});

it(`opens each at its press, whichever page of the sandbox is on screen`, async () => {
    const searched = jest.fn();
    const command = registerBuiltin(`workspace.goToAnything`, searched);
    await shell();
    press(`search`);
    expect(searched).toHaveBeenCalledTimes(1);
    command.dispose();
    press(`no-such-thing`);
    expect(searched).toHaveBeenCalledTimes(1);
});

it(`opens the assistant at its press, lit there, and goes back at the next`, async () => {
    const router = await shell();
    const settled = () => new Promise<void>((resolve) => void router.afterEach(() => resolve()));
    const there = settled();
    press(`assistant`);
    await there;
    expect(router.currentRoute.value.path).toBe(`/s/shop/assistant`);
    await nextTick();
    expect(last()?.[0]).toEqual([`assistant`, true]);
    const back = settled();
    press(`assistant`);
    await back;
    expect(router.currentRoute.value.path).toBe(`/s/shop/agents`);
});

it(`has nothing there with no sandbox open, and says nothing where there is no such bar`, async () => {
    activeSandboxId.value = undefined;
    await shell();
    expect(last()).toEqual([]);
    app?.unmount();
    said.length = 0;
    has = false;
    activeSandboxId.value = `shop`;
    await shell();
    app?.unmount();
    app = undefined;
    expect(said).toEqual([]);
});

it(`has the view's own first, its field in the middle, and the search there again once the view is gone`, async () => {
    hasControls = true;
    const query = ref(``);
    const steps: number[] = [];
    await shell(() =>
        useBarControls(() => [
            {
                id: `filter`,
                label: `Filter`,
                centre: true,
                field: { text: query.value, write: (text) => (query.value = text), step: (by) => void steps.push(by) },
            },
        ]),
    );
    const middle = () => said.at(-1)?.map(({ id, centre }) => [id, centre === true]);
    expect(middle()).toEqual([
        [`filter`, true],
        [`assistant`, false],
        [`search`, false],
        [`settings`, false],
    ]);
    // What was written is read, and said to have been.
    tell({ id: `filter`, is: `text`, text: `rust`, nth: 7 });
    await nextTick();
    expect(query.value).toBe(`rust`);
    expect(said.at(-1)?.[0]?.field).toEqual({ text: `rust`, heard: 7 });
    tell({ id: `filter`, is: `key`, key: `enter`, back: false });
    tell({ id: `filter`, is: `key`, key: `enter`, back: true });
    tell({ id: `filter`, is: `key`, key: `up`, back: false });
    expect(steps).toEqual([1, -1, -1]);
    shown.value = false;
    await nextTick();
    expect(middle()).toEqual([
        [`assistant`, false],
        [`search`, true],
        [`settings`, false],
    ]);
});

it(`gives an app that knows presses alone nothing it would draw as one`, async () => {
    await shell(() => useBarControls(() => [{ id: `filter`, label: `Filter`, centre: true, field: { text: ``, write: () => undefined } }]));
    expect(said.at(-1)?.map(({ id, centre }) => [id, centre])).toEqual([
        [`assistant`, undefined],
        [`search`, undefined],
        [`settings`, undefined],
    ]);
});
