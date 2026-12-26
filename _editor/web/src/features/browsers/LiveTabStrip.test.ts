// A drag along a window's run, over the strip as mounted: where a tab lands, and that letting it go is no pick of it. What
// each tab is and what a verb does are the caller's (stripTab.ts, tabVerbs.ts); the carry's rules are stripCarry's.
import "@intentic/testing/dom";
import { nextTick } from "vue";
import { mounting } from "../../testing/mounting";
import LiveTabStrip from "./LiveTabStrip.vue";
import type { StripGroup, StripTab } from "./stripTab";

const mount = mounting();
const own: StripGroup = { id: `own`, label: `Your browser`, mark: { kind: `icon`, icon: `user` }, current: true };
const tab = (id: string): StripTab => ({ id, label: id, icon: `globe`, closable: true, movable: true, pinned: false, group: own });

const pointer = (type: string, clientX: number): Event =>
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }), { pointerType: `mouse`, pointerId: 1 });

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
