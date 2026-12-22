import "@intentic/testing/dom";
import { ListFill, nextStep, RowGroup } from "@intentic/ui";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import {
    type App,
    createApp,
    createBlock,
    createCommentVNode,
    createElementBlock,
    defineComponent,
    Fragment,
    h,
    nextTick,
    openBlock,
    ref,
    renderList,
    type Slot,
    type VNode,
    withCtx,
} from "vue";

// Pins how a long list opens: a screenful in the press's own frame with the rest's height held, every row in the end, a
// short list whole at once, no row already on the page taken off or drawn again while the rest arrive.

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const renders = new Map<number, number>();
const Item = defineComponent({
    props: { of: { type: Number, required: true } },
    setup: (props) => () => {
        renders.set(props.of, (renders.get(props.of) ?? 0) + 1);
        return h(`p`, { "data-item": props.of }, `row ${props.of}`);
    },
});

const rowOf = (item: number, keyed: boolean): VNode => {
    openBlock();
    return createBlock(Item, keyed ? { key: item, of: item } : { of: item }, null, 8, [`of`]);
};
const listOf = (items: readonly number[], keyed: boolean): VNode => {
    openBlock(true);
    return createElementBlock(
        Fragment,
        null,
        renderList(items, (item) => rowOf(item, keyed)),
        keyed ? 128 : 256,
    );
};
// What a template's `<Item v-for :key />` with a heading before it and a note after it compiles to.
const slotOf = (items: () => readonly number[], keyed: boolean): Slot =>
    withCtx(() => [createCommentVNode(`v-if`, true), h(`h2`, `Rows`), listOf(items(), keyed), h(`footer`, `end`)]) as Slot;

const upTo = (count: number, from = 0): number[] => Array.from({ length: count }, (_unused, at) => at + from);

const mount = (first: readonly number[], { keyed = true, frame = `list` as `list` | `group` } = {}) => {
    renders.clear();
    const items = ref<readonly number[]>(first);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(
        defineComponent(() => {
            const slot = slotOf(() => items.value, keyed);
            return () => h(frame === `list` ? ListFill : RowGroup, null, { default: slot });
        }),
    );
    app.mount(el);
    const drawn = (): number[] => [...el.querySelectorAll<HTMLElement>(`[data-item]`)].map((row) => Number(row.dataset[`item`]));
    const rest = (): number => Number(el.querySelector<HTMLElement>(`[data-fill-rest]`)?.dataset[`fillRest`] ?? 0);
    const whole = (): Promise<void> => waitFor(() => expect([drawn(), rest()]).toEqual([[...items.value], 0]), { ...SETTLES, interval: 5 });
    return { el, items, drawn, rest, whole };
};

for (const frame of [`list`, `group`] as const) {
    it(`opens a long ${frame} on a screenful, then draws all of it in order`, async () => {
        const list = mount(upTo(150), { frame });
        const first = list.drawn();
        expect(first.length).toBeLessThan(40);
        expect(first).toEqual(upTo(first.length));
        expect(list.rest()).toBe(150 - first.length);
        // What is not a row of the list is there from the start, the spacer standing between the rows and the foot.
        expect(list.el.querySelector(`[data-fill-rest]`)?.nextElementSibling?.tagName).toBe(`FOOTER`);
        await list.whole();
        expect(list.el.querySelector(`footer`)?.previousElementSibling?.textContent).toBe(`row 149`);
    });
}

it(`mounts a short list whole, and a few rows arriving in a long one`, async () => {
    const list = mount(upTo(12));
    expect([list.drawn().length, list.rest()]).toEqual([12, 0]);
    list.items.value = upTo(24);
    await nextTick();
    expect([list.drawn().length, list.rest()]).toEqual([24, 0]);
});

it(`renders no row again while the rest arrive`, async () => {
    const list = mount(upTo(150));
    await list.whole();
    expect([...renders.values()].every((times) => times === 1)).toBe(true);
});

it(`keeps the rows on the page when a filter over them is cleared, and fills in around them`, async () => {
    const list = mount(upTo(150));
    await list.whole();
    list.items.value = [3, 77, 140];
    await nextTick();
    const row = list.el.querySelector(`[data-item="140"]`);
    list.items.value = upTo(150);
    await nextTick();
    expect(list.drawn().length).toBeLessThan(45);
    expect(list.el.querySelector(`[data-item="140"]`)).toBe(row);
    await list.whole();
    expect(list.el.querySelector(`[data-item="140"]`)).toBe(row);
});

it(`takes a change of the list while it is still filling`, async () => {
    const list = mount(upTo(150));
    list.items.value = [-1, ...upTo(149)];
    await nextTick();
    expect(list.drawn().slice(0, 3)).toEqual([-1, 0, 1]);
    await list.whole();
    list.items.value = upTo(150, 1000);
    await nextTick();
    expect(list.drawn().length).toBeLessThan(40);
    list.items.value = [5];
    await nextTick();
    expect([list.drawn(), list.rest()]).toEqual([[5], 0]);
});

it(`takes the lists drawn together out of one screenful, and starts over on the next pass`, async () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const later = ref(false);
    const group = (at: number) => h(ListFill, { key: at }, { default: slotOf(() => upTo(150, at * 1000), true) });
    app = createApp(() => h(`div`, later.value ? [group(4)] : [group(1), group(2), group(3)]));
    app.mount(el);
    const drawnOf = (at: number): number => el.querySelectorAll(`[data-item^="${at}"]`).length;
    expect(drawnOf(1)).toBeGreaterThan(15);
    expect([drawnOf(2), drawnOf(3)]).toEqual([6, 6]);
    const whole = drawnOf(1);
    later.value = true;
    await nextTick();
    expect(drawnOf(4)).toBe(whole);
});

it(`draws down to the row it is told to at once, and holds the rest`, async () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const least = ref(100);
    const slot = slotOf(() => upTo(400), true);
    app = createApp(() => h(ListFill, { least: least.value }, { default: slot }));
    app.mount(el);
    const drawn = (): number => el.querySelectorAll(`[data-item]`).length;
    expect(drawn()).toBe(100);
    least.value = 240;
    await nextTick();
    expect(drawn()).toBeGreaterThanOrEqual(240);
    expect(drawn()).toBeLessThan(400);
});

it(`fills a list without keys by place`, async () => {
    const list = mount(upTo(150), { keyed: false });
    expect(list.drawn().length).toBeLessThan(40);
    await list.whole();
});

it(`sizes a step by what the last one cost: down to the budget, twice as many at the most, never past the most`, () => {
    expect([nextStep(8, 32, 8), nextStep(1, 60, 8), nextStep(2, 1, 8), nextStep(8, 1, 8), nextStep(16, 10, 64)]).toEqual([4, 1, 4, 8, 25]);
});
