// Pins the peeked tab's only visual signal, italic, and the double-click that promotes it, asserted on the real
// rendered strip.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, ref } from "vue";
import FileTabs from "./FileTabs.vue";
import type { WorkspaceTab } from "../../../models/workspace/tabs/workspaceTabs";
import { IconStub } from "@intentic/ui/testing";

// scrollIntoView: FileTabs reads it at import; jsdom doesn't implement it.
(() => {
    globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
})();

const TABS: WorkspaceTab[] = [
    { kind: `file`, id: `src/kept.ts`, path: `src/kept.ts` },
    { kind: `file`, id: `src/peeked.ts`, path: `src/peeked.ts` },
];

const preview = ref<string | null>(null);
const kept: string[] = [];
let app: App | undefined;
let root: HTMLElement;

const mountStrip = async (): Promise<void> => {
    root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({
        render: () => h(FileTabs, { tabs: TABS, active: `src/peeked.ts`, preview: preview.value, onKeep: (id: string) => kept.push(id) }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {
        mounted(el: HTMLElement, binding: { value?: unknown }): void {
            el.setAttribute(`data-tooltip`, JSON.stringify(binding.value));
        },
    });
    app.mount(root);
    await nextTick();
    await nextTick();
};

// The tab drawing a given basename, by the label it painted.
const tabFor = (name: string): HTMLElement => [...root.querySelectorAll(`[data-tab]`)].find((tab) => tab.textContent?.trim() === name) as HTMLElement;
const labelOf = (name: string): HTMLElement => tabFor(name).querySelector(`span`) as HTMLElement;

beforeEach(() => {
    app?.unmount();
    app = undefined;
    preview.value = null;
    kept.length = 0;
});

// Checks class tokens, not a substring: `not-italic` contains `italic`, so a substring match would pass a dropped class
// silently.
const slant = (name: string): string[] => [...labelOf(name).classList].filter((token) => token === `italic` || token === `pr-[0.2em]`);
it(`draws the peeked tab in italic and leaves the kept ones upright`, async () => {
    preview.value = `src/peeked.ts`;

    await mountStrip();

    expect(slant(`peeked.ts`)).toEqual([`pr-[0.2em]`, `italic`]);
    expect(slant(`kept.ts`)).toEqual([]);
});

it(`tells the reader how to keep the tab it is about to replace`, async () => {
    preview.value = `src/peeked.ts`;

    await mountStrip();

    expect(tabFor(`peeked.ts`).getAttribute(`data-tooltip`)).toBe(
        JSON.stringify({ title: `Preview`, rows: [{ label: `Path`, value: `src/peeked.ts` }], note: `Double-click to keep` }),
    );
    expect(tabFor(`kept.ts`).getAttribute(`data-tooltip`)).toBe(JSON.stringify(`src/kept.ts`));
});

it(`asks to keep the tab that was double-clicked`, async () => {
    preview.value = `src/peeked.ts`;
    await mountStrip();

    tabFor(`peeked.ts`).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));

    expect(kept).toEqual([`src/peeked.ts`]);
});

it(`draws every tab upright when nothing is being peeked at`, async () => {
    await mountStrip();

    expect(slant(`peeked.ts`)).toEqual([]);
});
