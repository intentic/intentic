// Gesture wiring, menu rows, the close receipt and the stop on a pill: selection, labels, the undo window and the stop's
// course are pinned in panel/*.test.ts.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { IconStub } from "@intentic/ui/testing";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { commands } from "../../../workbench/commands/useCommands";
import { setTerminalMeta, terminalMeta } from "../../../models/terminal/terminalMeta";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { useNotifications } from "../../../workbench/notifications/notifications";
import TerminalStrip from "./TerminalStrip.vue";
import { settleStops } from "./terminalStops";
import type { TerminalTab } from "../useTerminal";

const minutesAgo = (minutes: number): number => Date.now() - minutes * 60_000;
// Labelled after their names, so a pill is found by what it says.
const shell = (name: string, over: Partial<TerminalTab> = {}): TerminalTab => ({
    name,
    label: name,
    kind: `shell`,
    running: true,
    activityAt: minutesAgo(0),
    ...over,
});

const mounted: App[] = [];
afterEach(async () => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
    document.body.replaceChildren();
    // PrimeVue's tooltip and overlays schedule their own removal on a zero-delay timer; run it while a document exists.
    await new Promise((resolve) => setTimeout(resolve));
    for (const name of [`a`, `b`, `c`, `d`]) {
        setTerminalMeta(name, { label: undefined, color: undefined, icon: undefined });
    }
    settleStops([]);
    useNotifications().dismissReceipt();
});

const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};

const stage = async (over: { readOnly?: boolean; groups?: string[][]; order?: TerminalTab[] } = {}) => {
    const layout = ref(over.groups ?? [[`a`], [`b`, `c`], [`d`]]);
    const tabs = {
        order: ref(over.order ?? [shell(`a`), shell(`b`), shell(`c`), shell(`d`)]),
        groups: computed(() => layout.value),
        answer: ref<`waiting` | `arrived` | `refused`>(`arrived`),
        remembered: computed(() => []),
        activeName: ref<string | undefined>(`a`),
        switchTab: jest.fn((_name: string) => undefined),
        joinTabs: jest.fn((_names: string[]) => undefined),
        unsplit: jest.fn((_name: string) => undefined),
        newTab: jest.fn(),
        splitTab: over.readOnly === true ? undefined : jest.fn((_name: string) => undefined),
        closeTabs: over.readOnly === true ? undefined : jest.fn((names: string[]) => names),
        reopenTabs: over.readOnly === true ? undefined : jest.fn(async (names: string[]) => names),
        forceQuit: over.readOnly === true ? undefined : jest.fn((_name: string) => undefined),
    };
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({
        render: () => h(TerminalStrip, { tabs, floating: { floats: computed(() => false), toggle: jest.fn() }, vertical: false }),
    });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    mounted.push(app);
    await settle();
    return { tabs, host };
};

const pill = (host: HTMLElement, label: string): HTMLElement =>
    [...host.querySelectorAll<HTMLElement>(`[data-term-tab] > div`)].find((segment) => segment.textContent?.trim().startsWith(label))!;
const press = async (el: Element, type: string, init: MouseEventInit = {}): Promise<void> => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    await settle();
};
// The open menu's rows in order, a separator as `—`, wherever PrimeVue drew its overlay.
const menuRows = (): string[] =>
    [...document.querySelectorAll(`[role="menuitem"], [role="separator"]`)].map((row) =>
        row.getAttribute(`role`) === `separator` ? `—` : (row.getAttribute(`aria-label`) ?? ``),
    );
const runCommand = (id: string): void => void commands.value.find((entry) => entry.command === id)?.handler();

describe(`pressing a pill`, () => {
    it(`switches on a plain press, and only selects under Shift or Ctrl`, async () => {
        const { tabs, host } = await stage();
        await press(pill(host, `d`), `click`, { shiftKey: true });
        await press(pill(host, `b`), `click`, { ctrlKey: true });
        expect(tabs.switchTab).not.toHaveBeenCalled();
        runCommand(`terminal.join`);
        expect(tabs.joinTabs.mock.calls).toEqual([[[`a`, `d`]]]);

        await press(pill(host, `d`), `click`);
        expect(tabs.switchTab.mock.calls).toEqual([[`d`]]);
    });

    it(`never kills a pill being renamed on a middle-click`, async () => {
        const { tabs, host } = await stage();
        const renamed = pill(host, `a`);
        await press(renamed, `dblclick`);
        await press(renamed, `auxclick`, { button: 1 });
        expect(tabs.closeTabs).not.toHaveBeenCalled();
    });
});

describe(`closing`, () => {
    const receipt = () => useNotifications().receipt.value;

    it(`closes a busy pill at once, and its receipt's Undo brings it back focused`, async () => {
        const { tabs, host } = await stage({ order: [shell(`a`), shell(`b`, { command: `cargo` })], groups: [[`a`], [`b`]] });
        host.querySelector<HTMLElement>(`[aria-label="Kill terminal, running cargo"]`)!.click();
        await settle();
        expect(tabs.closeTabs?.mock.calls).toEqual([[[`b`]]]);
        expect(document.querySelector(`[role="alertdialog"], [role="dialog"]`)).toBeNull();
        expect({ title: receipt()?.title, actions: receipt()?.actions?.map((action) => action.label) }).toEqual({ title: `Closed cargo`, actions: [`Undo`] });

        await receipt()?.actions?.[0]?.run();
        expect(tabs.reopenTabs?.mock.calls).toEqual([[[`b`]]]);
        expect(useTerminalPanel().requested.value?.name).toBe(`b`);
    });
});

describe(`renaming and restyling`, () => {
    const field = (host: HTMLElement): HTMLInputElement | null => host.querySelector<HTMLInputElement>(`input`);
    const type = async (host: HTMLElement, text: string, key: string): Promise<void> => {
        const input = field(host)!;
        input.value = text;
        input.dispatchEvent(new Event(`input`));
        input.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
        await settle();
    };

    it(`commits trimmed, and resets on an empty name`, async () => {
        const { host } = await stage();
        await press(pill(host, `a`), `dblclick`);
        await type(host, `  api  `, `Enter`);
        expect(terminalMeta(`a`).label).toBe(`api`);

        await press(pill(host, `api`), `dblclick`);
        expect(field(host)?.value).toBe(`api`);
        await type(host, ``, `Enter`);
        expect(terminalMeta(`a`).label).toBe(undefined);
    });
});

describe(`the context menus`, () => {
    // VSCode's list behaviour: inside the selection a right-click acts on all of it; outside, it retargets it.
    it(`retargets a selection a right-click lands outside of, to that one pill`, async () => {
        const { host } = await stage();
        await press(pill(host, `b`), `click`, { shiftKey: true });
        await press(pill(host, `d`), `contextmenu`);
        expect(menuRows().slice(0, 3)).toEqual([`Split terminal`, `—`, `Rename`]);
        const marked = [...host.querySelectorAll<HTMLElement>(`[data-term-tab]`)].map((tab) => tab.dataset[`marked`] !== undefined);
        expect(marked).toEqual([false, false, true]);
    });

    it(`offers and does no kill on a read-only strip`, async () => {
        const { host } = await stage({ readOnly: true });
        await press(pill(host, `a`), `auxclick`, { button: 1 });
        runCommand(`terminal.killInactive`);
        await press(pill(host, `a`), `contextmenu`);
        expect(menuRows()).toEqual([`Rename`, `Change color…`, `Change icon…`, `Move panel into new window`]);
        expect(document.querySelector(`[role="alertdialog"], [role="dialog"]`)).toBeNull();
    });
});
