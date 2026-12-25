import "@intentic/testing/dom";
import { createApp, defineComponent, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { useTerminalPresses } from "./useTerminalPresses";

// Pins the phone's way to the terminal: a press that asks for one goes to its page, once; a terminal that shows by itself
// takes nobody off theirs.

beforeEach(() => {
    activeSandboxId.value = `box`;
});
afterEach(() => {
    activeSandboxId.value = undefined;
});

const stage = async (at: string) => {
    const view = { render: () => null };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/s/:sandbox/terminal`, component: view, meta: { frame: `inside`, page: `terminal` } },
            { path: `/:rest(.*)*`, component: view },
        ],
    });
    await router.push(at);
    const pushed = jest.spyOn(router, `push`);
    const app = createApp(
        defineComponent({
            setup() {
                useTerminalPresses();
                return () => null;
            },
        }),
    );
    app.use(router);
    app.mount(document.createElement(`div`));
    return { app, pushed };
};

describe(`a press for the terminal on a phone`, () => {
    it(`goes to the terminal's page, and a terminal showing itself does not`, async () => {
        const { app, pushed } = await stage(`/s/box/workspace`);
        const panel = useTerminalPanel();
        panel.reveal(`job-push`);
        await nextTick();
        expect(pushed).not.toHaveBeenCalled();
        panel.openFocused(`job-push`);
        await nextTick();
        expect(pushed).toHaveBeenCalledTimes(1);
        expect(String(pushed.mock.calls[0]?.[0])).toMatch(/\/terminal$/u);
        app.unmount();
    });

    it(`stays on it when already there`, async () => {
        const { app, pushed } = await stage(`/s/box/terminal`);
        useTerminalPanel().spawnShell();
        await nextTick();
        expect(pushed).not.toHaveBeenCalled();
        app.unmount();
    });
});
