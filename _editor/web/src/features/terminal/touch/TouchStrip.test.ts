// The phone's bar over the terminals: what a press does, what the ⋯ and a long press offer, and that a split shows as
// terminals of its own. Closing's receipt and Undo are pinned with the desktop's strip (panel/TerminalStrip.test.ts).
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { providePageBack } from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { TerminalTab } from "../useTerminal";
import TouchStrip from "./TouchStrip.vue";

const tab = (name: string, over: Partial<TerminalTab> = {}): TerminalTab => ({ name, label: name, kind: `shell`, running: true, activityAt: Date.now(), ...over });

const mounted: App[] = [];
afterEach(async () => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
    document.body.replaceChildren();
    await new Promise((resolve) => setTimeout(resolve));
});
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};

const stage = async (over: { order?: TerminalTab[]; groups?: string[][]; active?: string } = {}) => {
    const order = over.order ?? [tab(`a`), tab(`b`)];
    const tabs = {
        order: ref(order),
        groups: computed(() => over.groups ?? order.map((each) => [each.name])),
        answer: ref<`waiting` | `arrived` | `refused`>(`arrived`),
        remembered: computed(() => []),
        activeName: ref<string | undefined>(over.active ?? `a`),
        switchTab: jest.fn((_name: string) => undefined),
        newTab: jest.fn(),
        closeTabs: jest.fn((names: string[]) => names),
        reopenTabs: jest.fn(async (names: string[]) => names),
        forceQuit: jest.fn((_name: string) => undefined),
        restart: jest.fn(),
    };
    const go = jest.fn();
    const find = jest.fn();
    const selectText = jest.fn((_name: string) => undefined);
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp(
        defineComponent({
            setup() {
                providePageBack(computed(() => ({ label: `Back`, go })));
                return () => h(TouchStrip, { tabs, find, selectText });
            },
        }),
    );
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    mounted.push(app);
    await settle();
    return { host, tabs, go, find, selectText };
};

const pill = (host: HTMLElement, name: string): HTMLElement => [...host.querySelectorAll<HTMLElement>(`button`)].find((each) => each.textContent?.trim() === name)!;
const labelled = (label: string): HTMLElement => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
const rows = (): string[] =>
    [...document.querySelectorAll(`[role="menuitem"], [role="separator"]`)].map((row) =>
        row.getAttribute(`role`) === `separator` ? `—` : (row.getAttribute(`aria-label`) ?? row.textContent?.trim() ?? ``),
    );

describe(`the terminal's bar on a phone`, () => {
    it(`goes back, switches and opens on one press each`, async () => {
        const { host, tabs, go } = await stage();
        labelled(`Back`).click();
        pill(host, `b`).click();
        labelled(`New terminal`).click();
        expect([go.mock.calls.length, tabs.switchTab.mock.calls, tabs.newTab.mock.calls.length]).toEqual([1, [[`b`]], 1]);
    });

    it(`closes only the terminal on screen, never one a finger meant to switch to`, async () => {
        const { tabs } = await stage();
        const closers = document.querySelectorAll<HTMLElement>(`button[aria-label="Kill terminal"]`);
        expect(closers).toHaveLength(1);
        closers[0]!.click();
        expect(tabs.closeTabs.mock.calls).toEqual([[[`a`]]]);
    });

    it(`shows a split as terminals of their own, and offers no way to make one`, async () => {
        const { host } = await stage({ groups: [[`a`, `b`]] });
        expect([pill(host, `a`), pill(host, `b`)]).not.toContain(undefined);
        labelled(`More actions`).click();
        await settle();
        expect(rows()).toEqual([
            `New terminal`,
            `Find`,
            `Select text`,
            `—`,
            `Rename`,
            `Restart shell`,
            `Kill terminal`,
            `—`,
            `Kill all terminals`,
        ]);
    });

    it(`brings a long-pressed terminal on screen, whose menu it then is`, async () => {
        const { host, tabs } = await stage();
        pill(host, `b`).dispatchEvent(new MouseEvent(`contextmenu`, { bubbles: true, cancelable: true }));
        await settle();
        expect(tabs.switchTab.mock.calls).toEqual([[`b`]]);
        expect(rows()).toContain(`Rename`);
    });

    it(`offers a log view no restart`, async () => {
        await stage({ order: [tab(`gate`, { kind: `process` })], active: `gate` });
        labelled(`More actions`).click();
        await settle();
        expect(rows()).toEqual([`New terminal`, `Find`, `Select text`, `—`, `Rename`, `Close log view`]);
    });
});
