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
        unmetered: undefined,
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

const GEMINI = { group: `google:gemini`, groupLabel: `Gemini models`, gates: { models: [`gemini`] } };
const THIRD = { group: `google:third-party`, groupLabel: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
const SLICE = { depth: 1, within: `week`, gates: { models: [`Fable`] } };

// A roomy five-hour session must not stand in for a spent week, nor hide a spent slice of one model.
it.each([
    [`every account-wide pool`, [pool(`week`, 91), pool(`session`, 56, { depth: 1, within: `week` }), pool(`fable`, 30, SLICE)], {}, [`9%`, `44%`]],
    [`the slice that binds as well`, [pool(`week`, 91), pool(`fable`, 100, SLICE)], { binding: pool(`fable`, 100, SLICE) }, [`9%`, `0%`]],
    [`the binding pool's whole family`, [pool(`week`, 58, GEMINI), pool(`session`, 3, GEMINI), pool(`other`, 80, THIRD)], { binding: pool(`week`, 58, GEMINI) }, [`42%`, `97%`]],
    [`one full bar once every pool has reset`, [], { percent: 0 }, [`100%`]],
    [`no figure for a model with no limit of its own`, [pool(`other`, 80, THIRD)], { unmetered: `Gemini 3.8 Flash` }, []],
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
    // Teleporting escapes the picker's clipping, not its paint order: hover cards live on the tooltip tier (1200).
    expect(card()!.classList.contains(`z-[1200]`)).toBe(true);
    // The session has room, but none of it can be used while the week that holds it is spent, so the week stands alone.
    expect(left(card()!)).toEqual([`0%`]);
    expect(anchor.querySelector(`.sr-only`)?.textContent).toContain(`week 0% left`);
    expect(anchor.querySelector(`.sr-only`)?.textContent).not.toContain(`session`);
    await point(`mouseleave`);
    expect(card()).toBeNull();
});

// What a reading cannot vouch for is said, not left to look like a measured figure.
it(`says when no limit covers the model, when one was served against the reading, and when the reading is old`, async () => {
    const { card, point } = meter([pool(`week`, 40)], { unmetered: `Gemini 3.8 Flash`, contradicted: `Claude Opus 4.6`, stale: true });
    await point(`mouseenter`, 200);
    for (const said of [`No limit is published for Gemini 3.8 Flash`, `Claude Opus 4.6 still answers`, `≤60%`, `Checked `]) {
        expect(card()!.textContent).toContain(said);
    }
});

// The card is a table under the models each family meters, the words about when only where there is something to wait for.
it(`heads each family with its models, and names no reset for an untouched limit`, async () => {
    const resetsAt = Math.round(Date.now() / 1000) + 259_200;
    const { card, point } = meter([
        pool(`gemini-week`, 58, { ...GEMINI, periodSeconds: 604_800, resetsAt }),
        pool(`gemini-session`, 0, { ...GEMINI, periodSeconds: 18_000, resetsAt }),
        pool(`other-week`, 29, { ...THIRD, periodSeconds: 604_800, resetsAt }),
    ]);
    await point(`mouseenter`, 200);
    const rows = [...card()!.querySelectorAll(`.grid > span`)].map((cell) => cell.textContent.trim()).filter((text) => text !== ``);
    const when = expect.any(String);
    expect(rows).toEqual([`Gemini`, `Left`, `Resets`, `Weekly`, `42%`, when, `5-hour session`, `100%`, `Claude and GPT`, `Weekly`, `71%`, when]);
});
