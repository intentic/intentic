import "@intentic/testing/dom";
import { nextTick } from "vue";
import type { PlanHeadroom, PlanLimitPool } from "../../../models/providers/usage/usageStatus";
import { mounting } from "../../../testing/mounting";
import UsageMeter from "./UsageMeter.vue";

// What is left of an account's allowances: a hairline per account-wide pool, and the whole breakdown on a card and to a
// screen reader. Drained, never filled: as wide as what is left.
const mount = mounting();
const pool = (id: string, percent: number, over: Partial<PlanLimitPool> = {}): PlanLimitPool => ({
    id,
    label: id,
    percent,
    group: `plan`,
    depth: 0,
    capped: false,
    resetsAt: 17e8,
    gates: `all`,
    ...over,
});
const meter = (pools: PlanLimitPool[], over: Partial<PlanHeadroom> = {}) => {
    const headroom: PlanHeadroom = {
        percent: 91,
        tone: `text-warning`,
        stale: false,
        measuredAt: Date.now(),
        unread: undefined,
        uncovered: [],
        contradicted: undefined,
        pools,
        binding: pools[0],
        ...over,
    };
    const anchor = mount(UsageMeter, { headroom }).querySelector(`span`)!;
    const left = (root: Element): string[] => [...root.querySelectorAll<HTMLElement>(`.ui-meter-fill`)].map((fill) => fill.style.width);
    const card = (): HTMLElement | null => document.querySelector<HTMLElement>(`.ui-anchored`);
    return {
        anchor,
        left,
        card,
        point: async (type: `mouseenter` | `mouseleave`, forMs = 0): Promise<void> => {
            anchor.dispatchEvent(new MouseEvent(type));
            jest.advanceTimersByTime(forMs);
            await nextTick();
            await nextTick();
        },
    };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const SLICE = { depth: 1, within: `week`, gates: { models: [`Fable`] } };

// A roomy five-hour session must not stand in for a spent week, nor hide a spent slice of one model.
it.each([
    [`every account-wide pool`, [pool(`week`, 91), pool(`session`, 56, { depth: 1, within: `week` }), pool(`fable`, 30, SLICE)], {}, [`9%`, `44%`]],
    [`the slice that binds as well`, [pool(`week`, 91), pool(`fable`, 100, SLICE)], { binding: pool(`fable`, 100, SLICE) }, [`9%`, `0%`]],
    [`one full bar once every pool has reset`, [], { percent: 0 }, [`100%`]],
])(`draws %s`, (_name, pools, over, widths) => {
    const { anchor, left } = meter(pools, over);
    expect(left(anchor)).toEqual(widths);
});

it(`opens its card for a pointer that stays, not one that sweeps past, and says the same to a screen reader`, async () => {
    const { anchor, card, left, point } = meter([pool(`week`, 100), pool(`session`, 0, { depth: 1, within: `week`, capped: true })], {
        percent: 100,
    });
    await point(`mouseenter`);
    await point(`mouseleave`, 200);
    expect(card()).toBeNull();
    await point(`mouseenter`, 200);
    // The session has room, but none of it can be used while the week that holds it is spent.
    expect(left(card()!)).toEqual([`0%`, `100%`]);
    expect(card()!.textContent).toContain(`on hold until week resets`);
    expect(anchor.querySelector(`.sr-only`)?.textContent).toContain(`session`);
    await point(`mouseleave`);
    expect(card()).toBeNull();
});

// What a reading cannot vouch for is said, not left to look like a measured figure.
it(`says which models no pool covers, and which one was served against the reading`, async () => {
    const { card, point } = meter([pool(`week`, 40)], { uncovered: [`gemini-3.8-flash`], contradicted: `claude-opus-4-6`, stale: true });
    await point(`mouseenter`, 200);
    for (const said of [`gemini-3.8-flash`, `claude-opus-4-6`, `≤60%`]) {
        expect(card()!.textContent).toContain(said);
    }
});
