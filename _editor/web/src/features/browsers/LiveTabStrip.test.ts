// A drag along a window's run, over the strip as mounted: where a tab lands, and that letting it go is no pick of it. What
// each tab is and what a verb does are the caller's (stripTab.ts, tabVerbs.ts); the carry's rules are stripCarry's.
import "@intentic/testing/dom";
import { h, nextTick, shallowRef } from "vue";
import { mounting } from "../../testing/mounting";
import LiveTabStrip from "./LiveTabStrip.vue";
import type { StripGroup, StripTab } from "./stripTab";

const mount = mounting();
const own: StripGroup = { id: `own`, label: `Your browser`, mark: { kind: `icon`, icon: `user` }, current: true };
const tab = (id: string): StripTab => ({ id, label: id, icon: `globe`, closable: true, movable: true, pinned: false, group: own });

const pointer = (type: string, clientX: number): Event =>
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, buttons: type === `pointerup` ? 0 : 1 }), {
        pointerType: `mouse`,
        pointerId: 1,
    });

test(`a carried tab lands where it is let go and is not picked; Escape puts it back, and a press that never travels picks`, async () => {
    const moved: [string, number][] = [];
    const picked: string[] = [];
    const host = mount(LiveTabStrip, {
        tabs: [tab(`p1`), tab(`p2`), tab(`p3`)],
        activeId: `p1`,
        onMove: (to: StripTab, at: number) => moved.push([to.id, at]),
        onPick: (chosen: StripTab) => picked.push(chosen.id),
    });
    await nextTick();
    const tabOf = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
    const click = (id: string): void => tabOf(id).querySelector<HTMLButtonElement>(`button[role="tab"]`)!.click();
    // The test document lays nothing out: three tabs of 100 side by side.
    for (const [index, id] of [`p1`, `p2`, `p3`].entries()) {
        Object.defineProperties(tabOf(id), { offsetLeft: { value: index * 100 }, offsetWidth: { value: 100 } });
    }

    tabOf(`p1`).dispatchEvent(pointer(`pointerdown`, 50));
    window.dispatchEvent(pointer(`pointermove`, 120));
    window.dispatchEvent(pointer(`pointermove`, 255));
    window.dispatchEvent(pointer(`pointerup`, 255));
    click(`p1`);
    expect(moved).toEqual([[`p1`, 2]]);
    expect(picked).toEqual([]);

    await nextTick();
    tabOf(`p2`).dispatchEvent(pointer(`pointerdown`, 150));
    window.dispatchEvent(pointer(`pointermove`, 20));
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
    window.dispatchEvent(pointer(`pointerup`, 20));
    expect(moved).toHaveLength(1);

    await nextTick();
    tabOf(`p3`).dispatchEvent(pointer(`pointerdown`, 250));
    window.dispatchEvent(pointer(`pointermove`, 252));
    window.dispatchEvent(pointer(`pointerup`, 252));
    click(`p3`);
    expect(picked).toEqual([`p3`]);
});

test(`of two that stand as one, each is pulled out by itself, and the seam between them moves both and lets them go`, async () => {
    const said: string[] = [];
    const host = mount(LiveTabStrip, {
        tabs: [tab(`p1`), { ...tab(`p2`), split: `7` }, { ...tab(`p3`), split: `7` }],
        activeId: `p1`,
        onMove: (one: StripTab, to: number) => said.push(`move ${one.id} ${to}`),
        onPart: (one: StripTab, to: number) => said.push(`part ${one.id} ${to}`),
        onJoin: (one: StripTab, by: StripTab, side: string) => said.push(`join ${one.id} ${side} of ${by.id}`),
        onSeparate: (one: StripTab) => said.push(`separate ${one.id}`),
        onPick: (one: StripTab) => said.push(`pick ${one.id}`),
    });
    await nextTick();
    const tabOf = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
    for (const [index, id] of [`p1`, `p2`, `p3`].entries()) {
        Object.defineProperties(tabOf(id), { offsetLeft: { value: index * 100 }, offsetWidth: { value: 100 } });
    }
    const drag = async (from: Element, x: number, to: number): Promise<void> => {
        from.dispatchEvent(pointer(`pointerdown`, x));
        window.dispatchEvent(pointer(`pointermove`, to));
        await nextTick();
    };
    const drop = async (at: number): Promise<void> => {
        window.dispatchEvent(pointer(`pointerup`, at));
        await new Promise((resolve) => setTimeout(resolve));
    };

    expect([...host.querySelectorAll(`.tab-seam`)].map((seam) => seam.closest<HTMLElement>(`[data-tab-id]`)?.dataset[`tabId`])).toEqual([`p3`]);
    await drag(tabOf(`p3`), 250, 280);
    // Out of its unit, neither is drawn as part of one.
    expect([tabOf(`p2`).dataset[`unit`], tabOf(`p3`).dataset[`unit`]]).toEqual([undefined, undefined]);
    await drop(280);
    await drag(tabOf(`p3`), 250, 180);
    await drop(180);
    const seam = host.querySelector<HTMLElement>(`.tab-seam`)!;
    await drag(seam, 200, 130);
    await drop(130);
    seam.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    seam.click();
    expect(said).toEqual([`part p3 2`, `join p3 left of p2`, `move p3 0`, `separate p3`, `pick p3`]);
});

test(`a close is pressed and never dragged by, a tab pressed twice from behind is picked once, and a third press on a seam is nobody's`, async () => {
    const said: string[] = [];
    const host = mount(LiveTabStrip, {
        tabs: [tab(`p1`), { ...tab(`p2`), split: `7` }, { ...tab(`p3`), split: `7` }],
        activeId: `p1`,
        onPick: (one: StripTab) => said.push(`pick ${one.id}`),
        onClose: (one: StripTab) => said.push(`close ${one.id}`),
        onSeparate: (one: StripTab) => said.push(`separate ${one.id}`),
        onMove: (one: StripTab) => said.push(`move ${one.id}`),
    });
    await nextTick();
    const buttonsOf = (id: string): readonly HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>(`[data-tab-id="${id}"] button`)];
    const click = (on: Element | undefined, detail: number): boolean | undefined =>
        on?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true, detail }));
    const [name, close] = [buttonsOf(`p2`)[0], buttonsOf(`p2`).at(-1)];
    close?.dispatchEvent(pointer(`pointerdown`, 90));
    window.dispatchEvent(pointer(`pointermove`, 250));
    window.dispatchEvent(pointer(`pointerup`, 98));
    click(close, 1);
    click(name, 1);
    click(name, 2);
    expect(said).toEqual([`close p2`, `pick p2`]);
    said.length = 0;
    // The two have moved apart by the third, and it is the close of one that is there.
    host.querySelector(`.tab-seam`)?.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true, detail: 2 }));
    click(close, 3);
    click(close, 4);
    expect(said).toEqual([`separate p3`]);
    click(close, 1);
    expect(said).toEqual([`separate p3`, `close p2`]);
});

test(`pressed twice a tab is pinned or let go, with no second pick, and a middle press closes it, pinned or not`, async () => {
    const said: string[] = [];
    const host = mount(LiveTabStrip, {
        tabs: [{ ...tab(`p1`), pinned: true, compact: true, pin: `on`, folded: { open: false } }, { ...tab(`p2`), pin: `off` }, tab(`p3`)],
        activeId: `p1`,
        onPick: (one: StripTab) => said.push(`pick ${one.id}`),
        onPin: (one: StripTab) => said.push(`pin ${one.id}`),
        onClose: (one: StripTab) => said.push(`close ${one.id}`),
    });
    await nextTick();
    const tabOf = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
    const nameOf = (id: string): HTMLElement => tabOf(id).querySelector<HTMLElement>(`[role="tab"]`)!;
    const press = (on: HTMLElement, type: `click` | `dblclick`, detail: number): boolean =>
        on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail }));
    const twice = (id: string): string[] => {
        said.length = 0;
        press(nameOf(id), `click`, 1);
        press(nameOf(id), `click`, 2);
        press(nameOf(id), `dblclick`, 2);
        // What comes under the pointer by a third press is not what was pressed.
        press(nameOf(`p3`), `click`, 3);
        return [...said];
    };
    expect(twice(`p1`)).toEqual([`pick p1`, `pin p1`]);
    expect(twice(`p2`)).toEqual([`pick p2`, `pin p2`]);
    // One the reader has no pin for is only gone to.
    expect(twice(`p3`)[0]).toBe(`pick p3`);
    expect(said.filter((one) => one.startsWith(`pin`))).toEqual([]);

    // A × closes its tab and the next one is under the second press, which is no double-click of that one.
    press(nameOf(`p2`), `click`, 1);
    said.length = 0;
    press(tabOf(`p3`).querySelector<HTMLElement>(`button:not([role="tab"])`)!, `click`, 1);
    press(nameOf(`p2`), `click`, 2);
    press(nameOf(`p2`), `dblclick`, 2);
    expect(said).toEqual([`close p3`, `pick p2`]);

    // No × to hit on the way to a pinned one.
    expect([tabOf(`p1`).querySelectorAll(`button`).length, tabOf(`p2`).querySelectorAll(`button`).length]).toEqual([1, 2]);
    said.length = 0;
    tabOf(`p1`).dispatchEvent(new MouseEvent(`auxclick`, { bubbles: true, cancelable: true, button: 1 }));
    expect(said).toEqual([`close p1`]);
});

test(`one tab in front stands on the plate; of two side by side the shape is under both, and the plate is the selected one's`, async () => {
    const liftOf = async (tabs: StripTab[]): Promise<HTMLElement | null> => {
        const host = mount(LiveTabStrip, { tabs, activeId: `p2` });
        await nextTick();
        return host.querySelector<HTMLElement>(`.strip-lift`);
    };
    expect((await liftOf([tab(`p1`), tab(`p2`), tab(`p3`)]))?.dataset[`alone`]).toBe(``);
    const both = await liftOf([tab(`p1`), { ...tab(`p2`), split: `7` }, { ...tab(`p3`), split: `7` }]);
    expect([both === null, both?.dataset[`alone`]]).toEqual([false, undefined]);
});

test(`what is folded into the tab in front is said to be out or not, with what came to it`, async () => {
    const drawn = (folded: StripTab[`folded`]): HTMLElement => {
        const host = mount(LiveTabStrip, { tabs: [{ ...tab(`p1`), folded }, tab(`p2`)], activeId: `p1` });
        return host.querySelector<HTMLElement>(`[data-tab-id="p1"] button[role="tab"]`)!;
    };
    expect(drawn(undefined).hasAttribute(`aria-expanded`)).toBe(false);
    expect(drawn({ open: false }).getAttribute(`aria-expanded`)).toBe(`false`);
    const out = drawn({ open: true, news: `Downloads` });
    expect(out.getAttribute(`aria-expanded`)).toBe(`true`);
    expect(out.textContent).toContain(`Downloads`);
});

test(`one held over from another window is shown where it is to come, and is this strip's once it is let go`, async () => {
    const tabs = shallowRef<readonly StripTab[]>([tab(`p1`)]);
    const host = mount({ setup: () => () => h(LiveTabStrip, { tabs: tabs.value, activeId: `p1` }) }, {});
    const comes = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>(`[data-joining]`)].map((one) => one.getAttribute(`data-tab-id`) ?? undefined);
    await nextTick();
    expect(comes()).toEqual([]);
    tabs.value = [tab(`p1`), { ...tab(`p9`), movable: false, closable: false, arriving: true }];
    await nextTick();
    expect(comes()).toEqual([`p9`]);
    const drawn = host.querySelector(`[data-tab-id="p9"]`);
    tabs.value = [tab(`p1`), tab(`p9`)];
    await nextTick();
    expect(comes()).toEqual([]);
    expect(host.querySelector(`[data-tab-id="p9"]`)).toBe(drawn);
});
