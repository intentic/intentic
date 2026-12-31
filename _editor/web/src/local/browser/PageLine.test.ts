import "@intentic/testing/dom";
import { nextTick, shallowReactive } from "vue";
import type { LocalBrowserTab } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import PageLine from "./PageLine.vue";

const mount = mounting();
const tab = (id: number, given: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://a.example/`,
    title: `A`,
    loading: false,
    back: false,
    forward: false,
    ...given,
});
const linesOf = (drawn: ParentNode): (string | null)[] => [...drawn.querySelectorAll(`[data-of]`)].map((line) => line.getAttribute(`data-of`));

it(`lies over each page in front that is on its way, loading or not, and over no other`, () => {
    const drawn = mount(PageLine, { tabs: [tab(1, { loading: true }), tab(2), tab(3, { moving: true })], shares: [1, 1, 2] });
    expect(linesOf(drawn)).toEqual([`1`, `3`]);
    const [first, last] = [...drawn.querySelectorAll<HTMLElement>(`[data-of]`)];
    expect(first?.style.left).not.toBe(last?.style.left);
});

it(`goes to its end as the page is there, and is just gone where another tab is in front`, async () => {
    const ends: number[] = [];
    const { animate } = Element.prototype;
    Object.assign(Element.prototype, {
        animate: () => {
            ends.push(1);
            return { finished: Promise.resolve() };
        },
    });
    try {
        const given = shallowReactive<Record<string, unknown> & { tabs: readonly LocalBrowserTab[]; shares: readonly number[] }>({
            tabs: [tab(1, { moving: true })],
            shares: [1],
        });
        const drawn = mount(PageLine, given);
        given.tabs = [tab(1)];
        await nextTick();
        await Promise.resolve();
        await nextTick();
        expect([linesOf(drawn), ends.length]).toEqual([[], 1]);
        given.tabs = [tab(1, { loading: true })];
        await nextTick();
        given.tabs = [tab(2)];
        await nextTick();
        expect([linesOf(drawn), ends.length]).toEqual([[], 1]);
    } finally {
        Object.assign(Element.prototype, { animate });
    }
});
