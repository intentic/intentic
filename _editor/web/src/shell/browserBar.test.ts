// What a sandbox in a tab of Intentic Browser has on the browser's bar, and what a press there does here.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { BrowserBarItem } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { registerBuiltin } from "../workbench/commands/builtinCommands";

let has = true;
const said: (readonly BrowserBarItem[])[] = [];
let press: (id: string) => void = () => undefined;
jest.doMock(`../app/environments/presence/intenticBrowser`, () => ({
    browserHasBar: () => has,
    inIntenticBrowser: () => true,
    announceBrowserSandbox: () => undefined,
    announceBrowserBar: (items: readonly BrowserBarItem[]) => void said.push(items),
    onBrowserBar: (heard: (id: string) => void) => {
        press = heard;
        return () => (press = () => undefined);
    },
}));
const { useBrowserBar } = await import(`./browserBar`);

let app: App | undefined;
const shell = async () => {
    const view = { render: () => null };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/s/:sandbox/agents`, name: `agents`, component: view },
            { path: `/s/:sandbox/settings`, name: `sandboxSettings`, component: view },
        ],
    });
    await router.push(`/s/shop/agents`);
    app = createApp({
        setup: () => {
            useBrowserBar();
            return () => h(`div`);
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
    said.length = 0;
    activeSandboxId.value = `shop`;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    activeSandboxId.value = undefined;
});

const last = () => said.at(-1)?.map(({ id, on }) => [id, on]);

it(`has the search and the settings there, and takes them down as the page goes`, async () => {
    await shell();
    expect(last()).toEqual([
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
