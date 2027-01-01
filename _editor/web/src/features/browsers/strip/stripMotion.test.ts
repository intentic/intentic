// Where the lifted shape is on its way from one tab to another, while the tabs themselves are on theirs, and what holds those.
import "@intentic/testing/dom";
import { effectScope } from "vue";
import { LEAVING, liftWay, type Moment, reachTo, type Span, useStripMotion } from "./stripMotion";

const WAY: readonly Moment[] = [
    { at: 0, reach: 0 },
    { at: 0.25, reach: 0.8 },
    { at: 0.5, reach: 1 },
    { at: 1, reach: 1 },
];
const rightOf = ({ left, width }: Span): number => left + width;

test(`the next tab is told to be on a side, and right beside what was in front but for the line between two runs`, () => {
    const from = { left: 200, width: 100 };
    expect(reachTo(from, { left: 300, width: 100 })).toEqual({ side: `right`, beside: true });
    expect(reachTo(from, { left: 308, width: 0 })).toEqual({ side: `right`, beside: true });
    expect(reachTo(from, { left: 100, width: 100 })).toEqual({ side: `left`, beside: true });
    expect(reachTo(from, { left: 500, width: 100 })).toEqual({ side: `right`, beside: false });
    expect(reachTo(from, { left: 0, width: 100 })).toEqual({ side: `left`, beside: false });
});

test(`the tab in front closed: the shape keeps its place, takes the next one in and comes back with it`, () => {
    const [from, next] = [
        { left: 200, width: 100 },
        { left: 300, width: 100 },
    ];
    const way = liftWay(from, next, from, `right`, WAY);
    expect(way.map(({ left }) => left)).toEqual([200, 200, 200, 200]);
    expect(rightOf(way[0]!)).toBe(300);
    // From when it has reached it, it ends where that tab ends at that moment.
    expect(rightOf(way[2]!)).toBe(350);
    expect(way.at(-1)).toEqual(from);
});

test(`the last one closed: the shape reaches back for the one before it, and lets go of the other as that goes`, () => {
    const [from, next] = [
        { left: 300, width: 100 },
        { left: 200, width: 100 },
    ];
    const way = liftWay(from, next, next, `left`, WAY);
    expect(way.map(({ left }) => left)).toEqual([300, 220, 200, 200]);
    expect(way.map(rightOf)).toEqual([400, 375, 350, 300]);
});

test(`what stays in front has the shape on it at every moment, as it moves and as it is given another width`, () => {
    const [from, to] = [
        { left: 200, width: 100 },
        { left: 120, width: 140 },
    ];
    expect(liftWay(from, from, to, undefined, WAY)).toEqual([from, { left: 180, width: 110 }, { left: 160, width: 120 }, to]);
});

/** A strip of tabs that are all as wide, whatever stands on it, and the widths each was told to go through. */
const stripOf = (...ids: readonly string[]) => {
    const told = new Map<string, readonly unknown[]>();
    const strip = document.createElement(`div`);
    const watched = (el: HTMLElement): HTMLElement => {
        el.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);
        el.animate = (frames) => {
            told.set(
                el.id,
                (Array.isArray(frames) ? frames : []).map(({ width }) => width),
            );
            return Object.assign(new EventTarget(), { cancel: () => undefined, effect: null }) as unknown as Animation;
        };
        return el;
    };
    const add = (id: string): HTMLElement => {
        const tab = watched(Object.assign(document.createElement(`div`), { id }));
        strip.append(tab);
        return tab;
    };
    watched(strip);
    ids.forEach(add);
    const scope = effectScope();
    const motion = scope.run(() =>
        useStripMotion({ strip: () => strip, rest: async () => undefined, lift: () => undefined, isCarrying: () => false, moved: () => undefined }),
    )!;
    return { told, add, motion, tab: (id: string) => strip.querySelector<HTMLElement>(`#${id}`)!, end: () => scope.stop() };
};

test(`as one comes or goes every tab is held to its width, one that stays as wide as it was and one all but gone too`, async () => {
    const { told, add, motion, tab, end } = stripOf(`a`, `b`, `c`);
    motion.before();
    add(`d`);
    await motion.play();
    expect([...told]).toEqual(expect.arrayContaining([`a`, `b`, `c`, `d`].map((id) => [id, [`100px`, `100px`]])));

    told.clear();
    motion.before();
    motion.leave(tab(`b`), () => undefined);
    await motion.play();
    expect(tab(`b`).hasAttribute(LEAVING)).toBe(true);
    // Another comes at its very end: nothing of it is seen by then.
    tab(`b`).style.marginRight = `-100px`;
    told.clear();
    motion.before();
    add(`e`);
    await motion.play();
    expect([...told]).toEqual(expect.arrayContaining([`a`, `b`, `c`, `d`, `e`].map((id) => [id, [`100px`, `100px`]])));
    end();
});
