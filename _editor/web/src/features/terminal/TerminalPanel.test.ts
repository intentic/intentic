// Every close is one press with no dialog, idle or busy (`command`, since `running` is always true for web-* shells), and
// its receipt names what went, with Undo. The sweep shares this field; the pane is mocked.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import Tooltip from "primevue/tooltip";
import { IconStub } from "@intentic/ui/testing";
import { resetSandboxScope } from "@intentic/extension-api";
import { type App, createApp, h, nextTick, ref } from "vue";

(() => {
    // xterm needs a canvas jsdom doesn't implement; the pane is mocked, but PrimeVue's overlays still touch it.
    globalThis.HTMLCanvasElement.prototype.getContext ??= (() => null) as never;
})();

const activeSandboxId = ref<string | undefined>(`sbx-a`);
jest.doMock(`../../app/storage/activeSandbox`, () => ({
    ACTIVE_KEY: `intentic.activeSandboxId`,
    activeSandboxId,
    sandboxKey: (...parts: unknown[]) => [...parts, activeSandboxId],
}));
jest.doMock(`../../client/sandbox/sandboxClient`, () => ({ sandboxJson: jest.fn() }));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ reachable: ref(true), activeSandboxId }),
}));
jest.doMock(`./terminalSession`, () => ({
    createTerminalSession: (name: string) => ({ name, term: { input: jest.fn() } }),
    mountTerminalSession: jest.fn(),
    parkTerminalSession: jest.fn(),
    disposeTerminalSession: jest.fn(),
    retypeTerminalSession: jest.fn(),
    retintTerminalSession: jest.fn(),
    tellTerminalPresence: jest.fn(),
    copySelection: jest.fn(),
    pasteIntoTerminal: jest.fn(),
}));
// The shared list as the daemon's push frames leave it; a case assigns it to play a frame arriving.
const pushed = ref<unknown[]>([]);
// Query cache reaches the network on its own schedule; stubbed down to the two writes the strip makes.
jest.doMock(`../../models/terminal/terminalsQuery`, () => ({
    useTerminalsQuery: () => ({ sessions: pushed, refetch: jest.fn() }),
    addPendingTerminal: jest.fn(),
    dropPendingTerminal: jest.fn(),
    listTerminals: jest.fn(async () => []),
    refreshTerminals: jest.fn(async () => undefined),
    killTerminal: jest.fn(async () => undefined),
    closeTerminal: jest.fn(async () => Date.now()),
    reopenTerminal: jest.fn(async () => false),
    forceQuitTerminal: jest.fn(async () => undefined),
    UNDO_MS: 10_000,
}));

const { default: TerminalPanel } = await import("./TerminalPanel.vue");
const { commands } = await import("../../workbench/commands/useCommands");
const { receipt, dismissReceipt } = (await import("../../workbench/notifications/notifications")).useNotifications();

type Listed = { name: string; kind: "shell" | "panel" | "process"; running: boolean; activityAt: number; label?: string; command?: string };
// Minutes since last activity; stated per fixture so no case silently decides its own threshold.
const minutesAgo = (minutes: number): number => Date.now() - minutes * 60_000;
const idle = (name: string, quietMinutes = 0): Listed => ({ name, kind: `shell`, running: true, activityAt: minutesAgo(quietMinutes) });
const busy = (name: string, command: string): Listed => ({ name, kind: `shell`, running: true, command, activityAt: minutesAgo(0) });
// A pane whose last window has exited: a dev server that stopped. (A finished one-shot run lists as a job and leaves
// the strip on its own, so the sweep never meets one.)
const finished = (name: string): Listed => ({ name, kind: `panel`, label: name, running: false, activityAt: 0 });

const mounted: { app: App; host: HTMLElement }[] = [];
afterEach(async () => {
    for (const { app, host } of mounted.splice(0)) {
        app.unmount();
        host.remove();
    }
    // PrimeVue's tooltip directive schedules its own removal on a zero-delay timer as it unmounts (tooltip/index.mjs,
    // `unmounted` -> `hide(el, 0)`). Run it here, while there is still a document for it to read: left pending, it
    // fires after this file's environment is torn down and fails the run as an unhandled `document is not defined`.
    await new Promise((resolve) => setTimeout(resolve));
    // Strip remembers active tab/splits per sandbox; clear localStorage so cases don't inherit the last focus.
    localStorage.clear();
    pushed.value = [];
    dismissReceipt();
    // A close is held per sandbox for its undo window; a fresh scope lets the next case list the same names again.
    resetSandboxScope();
});

// One panel over a fixed session list, plus the closes and reopens it issued.
const openPanel = async (sessions: Listed[], extra: { poppable?: boolean } = {}) => {
    const closed: string[] = [];
    const reopened: string[] = [];
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({
        render: () =>
            h(TerminalPanel, {
                storageKey: `test`,
                resizable: false,
                ...extra,
                source: {
                    list: () => Promise.resolve(sessions),
                    create: () => `web-new`,
                    kill: () => Promise.resolve(),
                    close: (name: string) => {
                        closed.push(name);
                        return Promise.resolve(Date.now() + 10_000);
                    },
                    reopen: (name: string) => {
                        reopened.push(name);
                        return Promise.resolve(true);
                    },
                },
            }),
    });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, Tooltip);
    app.mount(host);
    mounted.push({ app, host });
    // Mount awaits the first list, which the strip then renders.
    await nextTick();
    await nextTick();
    await nextTick();
    return { closed, reopened, host };
};

// × of a given pill; the kill button's aria-label is where the running command appears for a screen reader.
const closeButton = (host: HTMLElement, label: string): HTMLElement => {
    const found = [...host.querySelectorAll(`[aria-label]`)].find((el) => (el.getAttribute(`aria-label`) ?? ``).startsWith(label));
    expect(found, `no close button labelled ${label}`).toEqual(expect.any(Object));
    return found as HTMLElement;
};
// Runs the panel's own command registration (shared by the row handler and the palette), not a menu click.
const runCommand = (id: string): void => {
    const registered = commands.value.find((entry) => entry.command === id);
    expect(registered, `no command registered as ${id}`).toEqual(expect.any(Object));
    registered?.handler();
};

test(`an idle shell closes on one click: no dialog`, async () => {
    const { closed, host } = await openPanel([idle(`web-aaa`)]);
    closeButton(host, `Kill terminal`).click();
    await nextTick();
    expect(closed).toEqual([`web-aaa`]);
    expect(document.querySelector(`[role="dialog"], [role="alertdialog"]`)).toBeNull();
});

// The question is asked afterwards instead, as Undo: closing a busy terminal is one press, and the receipt names what ran.
test(`a shell with a command running closes on one click too, and the receipt says what it ran`, async () => {
    const { closed, host } = await openPanel([busy(`web-aaa`, `pnpm build`), idle(`web-bbb`)]);
    closeButton(host, `Kill terminal, running pnpm build`).click();
    await nextTick();
    expect(closed).toEqual([`web-aaa`]);
    expect(document.querySelector(`[role="dialog"], [role="alertdialog"]`)).toBeNull();
    expect(receipt.value?.title).toBe(`Closed pnpm build`);
    expect(host.textContent).not.toContain(`pnpm build`);
});

test(`Undo brings a closed terminal back`, async () => {
    const { reopened, host } = await openPanel([busy(`web-aaa`, `vitest`), idle(`web-bbb`)]);
    closeButton(host, `Kill terminal, running vitest`).click();
    await nextTick();
    await receipt.value?.actions?.[0]?.run();
    await nextTick();
    expect(reopened).toEqual([`web-aaa`]);
    expect(closeButton(host, `Kill terminal, running vitest`)).toEqual(expect.any(Object));
});

test(`the strip says what a busy terminal is running`, async () => {
    const { host } = await openPanel([busy(`web-aaa`, `pnpm build`), idle(`web-bbb`)]);
    expect(host.textContent).toContain(`pnpm build`);
    expect(closeButton(host, `Kill terminal, running pnpm build`)).toEqual(expect.any(Object));
});

// The pill around a given ×: a shell's label is its strip number, so the kill button's own wording is what tells
// two pills apart here, the same string the cases above assert on.
const pillAround = (host: HTMLElement, killLabel: string): HTMLElement => {
    const kill = [...host.querySelectorAll(`[data-term-tab] [aria-label]`)].find((el) => el.getAttribute(`aria-label`) === killLabel);
    expect(kill, `no pill whose × reads "${killLabel}"`).toEqual(expect.any(Object));
    return (kill as HTMLElement).parentElement as HTMLElement;
};
const middlePress = (el: HTMLElement): void => {
    el.dispatchEvent(new MouseEvent(`auxclick`, { bubbles: true, cancelable: true, button: 1 }));
};

// Middle-click is the pill's × pressed: the same close, aimed at the pill under the pointer rather than the focused one.
test(`a middle-click closes the pill it landed on, busy or not`, async () => {
    const { closed, host } = await openPanel([busy(`web-aaa`, `pnpm build`), idle(`web-bbb`)]);
    middlePress(pillAround(host, `Kill terminal`));
    await nextTick();
    middlePress(pillAround(host, `Kill terminal, running pnpm build`));
    await nextTick();
    expect(closed).toEqual([`web-bbb`, `web-aaa`]);
    expect(document.querySelector(`[role="dialog"], [role="alertdialog"]`)).toBeNull();
});

// A shell reaching its prompt moves nothing but `command` in the pushed list (the daemon's frame from the zsh hook); the
// strip follows it, rather than keeping the busy dot and naming the old command until another session starts or ends.
test(`a command finishing clears the busy pill: the next close names the terminal, not what it ran`, async () => {
    const sessions = [busy(`web-aaa`, `git`)];
    pushed.value = [...sessions];
    const { closed, host } = await openPanel(sessions);
    expect(pillAround(host, `Kill terminal, running git`)).toEqual(expect.any(Object));

    sessions.splice(0, 1, idle(`web-aaa`));
    pushed.value = [...sessions];
    await nextTick();
    await nextTick();
    await nextTick();

    expect(host.textContent).not.toContain(`git`);
    closeButton(host, `Kill terminal`).click();
    await nextTick();
    expect(closed).toEqual([`web-aaa`]);
    expect(receipt.value?.title).toBe(`Closed Terminal 1`);
});

// Selection logic has its own cases in terminalSweep.test.ts; this is the panel enacting it.
test(`the sweep takes the quiet and the finished without asking`, async () => {
    const { closed } = await openPanel([
        idle(`web-here`, 90),
        idle(`web-old`, 42),
        idle(`web-fresh`, 1),
        busy(`web-build`, `pnpm build`),
        finished(`panel-app`),
    ]);
    expect(closed).toEqual([]);
    runCommand(`terminal.killInactive`);
    await nextTick();
    expect(document.querySelector(`[role="dialog"], [role="alertdialog"]`)).toBeNull();
    // `web-here` is the open tab, `web-fresh` is recent, `web-build` is busy: all spared.
    expect(closed).toEqual([`web-old`, `panel-app`]);
    expect(receipt.value?.title).toBe(`Closed 2 terminals`);
});

test(`a sweep of nothing but dead panes goes through`, async () => {
    const { closed } = await openPanel([idle(`web-here`, 90), finished(`panel-app`)]);
    runCommand(`terminal.killInactive`);
    await nextTick();
    expect(closed).toEqual([`panel-app`]);
});

test(`a strip of terminals in use sweeps nothing, and says nothing`, async () => {
    const { closed } = await openPanel([idle(`web-here`, 90), idle(`web-fresh`, 2), busy(`web-build`, `vitest`)]);
    runCommand(`terminal.killInactive`);
    await nextTick();
    expect(closed).toEqual([]);
    expect(receipt.value).toBeUndefined();
});

// A phone has no windows: the pop-out there opened a second browser tab with a second copy of the terminal.
const popOut = (host: HTMLElement): Element | undefined =>
    [...host.querySelectorAll(`[aria-label]`)].find((el) => (el.getAttribute(`aria-label`) ?? ``).startsWith(`New window`));

test(`the panel offers its own window where it can have one`, async () => {
    const { host } = await openPanel([idle(`web-1`)]);
    expect(popOut(host)).toEqual(expect.any(Object));
});

test(`a panel that cannot have a window offers none`, async () => {
    const { host } = await openPanel([idle(`web-1`)], { poppable: false });
    expect(popOut(host)).toBeUndefined();
});
