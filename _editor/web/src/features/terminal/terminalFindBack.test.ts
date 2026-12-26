// A phone's terminal opens its find bar from a menu, over the output: Back puts it away and the terminal stays.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import * as actualUi from "@intentic/ui";
import PrimeVue from "primevue/config";
import { ref } from "vue";
import { mounting } from "../../testing/mounting";

const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), coarse: ref(true), mobile: ref(true) }) }));
const gone = { dispose: jest.fn() };
jest.doMock(`./terminalSession`, () => ({
    createTerminalSession: (name: string) => ({
        name,
        term: { input: jest.fn(), focus: jest.fn(), buffer: { active: { viewportY: 0, baseY: 0 }, onBufferChange: () => gone }, onScroll: () => gone, onWriteParsed: () => gone },
        search: { onDidChangeResults: () => gone, clearDecorations: jest.fn(), findNext: jest.fn(), findPrevious: jest.fn() },
    }),
    mountTerminalSession: jest.fn(),
    parkTerminalSession: jest.fn(),
    disposeTerminalSession: jest.fn(),
    retypeTerminalSession: jest.fn(),
    retintTerminalSession: jest.fn(),
    tellTerminalPresence: jest.fn(),
    copySelection: jest.fn(),
    pasteIntoTerminal: jest.fn(),
}));
jest.doMock(`./touch/TouchStrip.vue`, () => ({ default: { render: () => null } }));
jest.doMock(`./touch/TouchKeys.vue`, () => ({ default: { render: () => null } }));
jest.doMock(`../../models/terminal/terminalsQuery`, () => ({
    useTerminalsQuery: () => ({ sessions: ref([]), refetch: jest.fn() }),
    addPendingTerminal: jest.fn(),
    refreshTerminals: jest.fn(async () => undefined),
    UNDO_MS: 10_000,
}));
const { default: TerminalPanel } = await import("./TerminalPanel.vue");
const { commands } = await import("../../workbench/commands/useCommands");
const mount = mounting();

it(`closes the find bar on back and spends its entry`, async () => {
    const session = { name: `web-aaa`, kind: `shell`, running: true, activityAt: 0 } as const;
    mount(
        TerminalPanel,
        { storageKey: `test`, resizable: false, source: { list: async () => [session], create: () => `web-new`, kill: async () => undefined } },
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    history.replaceState({ position: 4 }, ``);
    const field = (): Element | null => document.querySelector(`input[aria-label], input[placeholder]`);
    expect(field()).toBeNull();
    await waitFor(() => {
        commands.value.find((entry) => entry.command === `terminal.find`)!.handler();
        expect(field()).not.toBeNull();
    });
    history.back();
    await waitFor(() => expect(field()).toBeNull());
    expect(history.state).toEqual({ position: 4 });
});
