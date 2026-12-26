import "@intentic/testing/dom";
import { nextTick } from "vue";
import { formatClock } from "@intentic/ui/format";
import type { CacheStanding } from "../../models/fleet/promptCache";
import { mounting } from "../../testing/mounting";
import KeepWarmPanel from "./KeepWarmPanel.vue";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date(`2026-12-22T09:00:00Z`).getTime();

const mount = mounting();

const panelOf = (over: Partial<CacheStanding> = {}) => {
    const el = mount(KeepWarmPanel, {
        agent: {
            id: `cnv_warm`,
            status: `ready`,
            attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
            contextTokens: 317_000,
            promptCache: { at: NOW - 6 * MINUTE, ttlMs: HOUR, rollsAt: NOW + 15 * HOUR, keepableUntil: NOW + 9 * HOUR },
            ...over,
        },
    });
    return {
        el,
        line: (): string => (el.querySelector(`[data-warm-line]`)?.textContent ?? ``).replaceAll(/\s+/g, ` `).trim(),
        buttons: (): HTMLButtonElement[] => [...el.querySelectorAll(`button`)],
        lit: (): number => el.querySelectorAll(`[data-ember="lit"]`).length,
    };
};

beforeEach(() => void jest.useFakeTimers({ now: NOW }));
afterEach(() => void jest.useRealTimers());

it(`shows what a length would do before it is pressed, and puts it back after`, async () => {
    const { el, line, buttons, lit } = panelOf();
    const four = buttons()[2]!;
    four.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(line()).toBe(`Cheap until ${formatClock(NOW + 4 * HOUR)}`);
    // Each refresh is paid for: the band lights as many as the button names.
    expect(lit()).toBe(Number(four.textContent?.match(/\d+$/)?.[0]));
    el.querySelector(`[data-warm-band]`)?.parentElement?.dispatchEvent(new Event(`pointerleave`));
    await nextTick();
    expect([line(), lit()]).toEqual([`Cheap for 54m`, 0]);
});

// Every length ends a second later each second, and a button remade under the pointer loses its hover and its press.
it(`keeps its buttons as the clock moves`, async () => {
    const { line, buttons } = panelOf();
    const before = buttons();
    jest.advanceTimersByTime(3000);
    await nextTick();
    expect(line()).toBe(`Cheap for 53m 57s`);
    expect(buttons().every((button, index) => button === before[index])).toBe(true);
});

it(`says since when and why once a hold ended early, with nothing left to press`, () => {
    const at = NOW - 70 * MINUTE;
    const { el, line, buttons } = panelOf({
        promptCache: { at: NOW - 3 * HOUR, ttlMs: HOUR, keepableUntil: NOW - HOUR },
        keepWarm: { since: NOW - 4 * HOUR, until: NOW, refreshes: 1, ended: { at, reason: `allowance`, detail: `88%` } },
    });
    expect(line()).toBe(`Full price since ${formatClock(at)}`);
    expect(el.textContent).toContain(`88%`);
    expect(el.textContent).toContain(`317K tokens`);
    expect(buttons()).toHaveLength(0);
});
