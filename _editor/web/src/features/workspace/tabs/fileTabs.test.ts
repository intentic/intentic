import "@intentic/testing/dom";
import { type App, h, nextTick, ref } from "vue";
import type { WorkspaceTab } from "../../../models/workspace/tabs/workspaceTabs";
import { mounting } from "../../../testing/mounting";
import FileTabs from "./FileTabs.vue";

// jsdom lays nothing out, so a reveal is asserted as the scrollIntoView it asks for.
const reveals: string[] = [];
globalThis.Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    reveals.push(this.textContent?.trim() ?? ``);
};

const TABS: WorkspaceTab[] = [`kept`, `peeked`, `far`].map((name) => ({ kind: `file`, id: `src/${name}.ts`, path: `src/${name}.ts` }));
const mount = mounting();
const tips = new Map<string, unknown>();
const recordTips = (app: App): void => {
    app.directive(`tooltip`, (el: HTMLElement, { value }) => void tips.set(el.textContent?.trim() ?? ``, value));
};
const mountStrip = (props: { active: string | null; preview?: string }) => {
    const heard: string[] = [];
    const root = mount(FileTabs, {
        tabs: TABS,
        ...props,
        onClose: (id: string) => heard.push(`close ${id}`),
        onSelect: (id: string) => heard.push(`select ${id}`),
        onKeep: (id: string) => heard.push(`keep ${id}`),
    }, { plugins: [recordTips] });
    const tab = (name: string): HTMLElement => [...root.querySelectorAll<HTMLElement>(`[data-tab]`)].find((el) => el.textContent?.trim() === `${name}.ts`)!;
    return { heard, tab };
};
const middle = (el: Element | null): void => void el?.dispatchEvent(new MouseEvent(`auxclick`, { bubbles: true, cancelable: true, button: 1 }));

it(`closes the tab a middle press lands on, once and without selecting it, from its × too`, () => {
    const { heard, tab } = mountStrip({ active: `src/kept.ts` });
    middle(tab(`far`));
    middle(tab(`peeked`).querySelector(`button`));
    tab(`kept`).dispatchEvent(new MouseEvent(`auxclick`, { bubbles: true, cancelable: true, button: 2 }));
    tab(`kept`).querySelector(`button`)!.click();
    expect(heard).toEqual([`close src/far.ts`, `close src/peeked.ts`, `close src/kept.ts`]);
});

it(`marks the tab about to be replaced, and keeps the one double-clicked`, () => {
    const { heard, tab } = mountStrip({ active: `src/peeked.ts`, preview: `src/peeked.ts` });
    // Whole class names: `not-italic` holds `italic`.
    expect([`kept`, `peeked`].map((name) => tab(name).querySelector(`.italic`) !== null)).toEqual([false, true]);
    // Italic alone does not say how to keep it, so its hover does; a kept tab hovers with its bare path.
    expect([tips.get(`kept.ts`), tips.get(`peeked.ts`)]).toEqual([
        `src/kept.ts`,
        { title: `Preview`, rows: [{ label: `Path`, value: `src/peeked.ts` }], note: `Double-click to keep` },
    ]);
    tab(`peeked`).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    expect(heard).toEqual([`keep src/peeked.ts`]);
});

// A tab focused from the tree, the Changes panel or a reload can stand past the edge of the strip.
it(`scrolls the focused tab into view, on the first frame and when the focus moves`, async () => {
    const active = ref(`src/far.ts`);
    reveals.length = 0;
    mount({ setup: () => () => h(FileTabs, { tabs: TABS, active: active.value }) });
    await nextTick();
    active.value = `src/kept.ts`;
    await nextTick();
    await nextTick();
    expect(reveals).toEqual([`far.ts`, `kept.ts`]);
});
