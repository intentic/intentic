// The keep-warm panel says one thing at a time and draws the rest: until when, a band, and a button per length. Looking
// at a length shows what pressing it would do, on the line and on the band both.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick } from "vue";
import { formatClock } from "@intentic/ui/format";
import { IconStub } from "@intentic/ui/testing";
import type { CacheStanding } from "../../models/fleet/promptCache";
import KeepWarmPanel from "./KeepWarmPanel.vue";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date(`2026-12-22T09:00:00Z`).getTime();

const agent = (over: Partial<CacheStanding> = {}): CacheStanding & { id: string } => ({
    id: `cnv_warm`,
    status: `ready`,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    contextTokens: 317_000,
    promptCache: { at: NOW - 6 * MINUTE, ttlMs: HOUR, rollsAt: NOW + 15 * HOUR, keepableUntil: NOW + 9 * HOUR },
    ...over,
});

let app: App | undefined;

const mount = async (of: CacheStanding & { id: string }): Promise<HTMLElement> => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(KeepWarmPanel, { agent: of }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    await nextTick();
    return element;
};

const lineOf = (el: HTMLElement): string => (el.querySelector(`[data-warm-line]`)?.textContent ?? ``).replaceAll(/\s+/g, ` `).trim();
const buttons = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll(`button`)];
const litEmbers = (el: HTMLElement): number => el.querySelectorAll(`[data-ember="lit"]`).length;

beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    jest.useRealTimers();
});

it(`says how long is left and lights no refresh while nothing holds the cache`, async () => {
    const el = await mount(agent());
    expect(lineOf(el)).toBe(`Cold in 54m`);
    expect(buttons(el)).toHaveLength(4);
    expect(litEmbers(el)).toBe(0);
});

it(`shows what a length would do before it is pressed, and puts it back after`, async () => {
    const el = await mount(agent());
    const four = buttons(el)[2]!;
    four.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(lineOf(el)).toBe(`Warm until ${formatClock(NOW + 4 * HOUR)}`);
    expect(litEmbers(el)).toBe(Number(four.textContent?.match(/\d+$/)?.[0]));
    el.querySelector(`[data-warm-band]`)?.parentElement?.dispatchEvent(new Event(`pointerleave`));
    await nextTick();
    expect(lineOf(el)).toBe(`Cold in 54m`);
});

// Every length ends a second later each second, and a button remade under the pointer loses its hover and its press.
it(`keeps its buttons as the clock moves`, async () => {
    const el = await mount(agent());
    const before = buttons(el);
    jest.advanceTimersByTime(3000);
    await nextTick();
    expect(lineOf(el)).toBe(`Cold in 53m 57s`);
    expect(buttons(el).every((button, index) => button === before[index])).toBe(true);
});

it(`offers the stop beside a running hold`, async () => {
    const until = NOW + 200 * MINUTE;
    const el = await mount(agent({ keepWarm: { since: NOW - HOUR, until, refreshes: 0 } }));
    expect(lineOf(el)).toBe(`Warm until ${formatClock(until)}`);
    expect(el.querySelector(`[aria-label="Stop keeping warm"]`)).not.toBeNull();
    expect(litEmbers(el)).toBe(3);
});

it(`says since when and why once a hold ended early, with nothing left to press`, async () => {
    const at = NOW - 70 * MINUTE;
    const el = await mount(
        agent({
            promptCache: { at: NOW - 3 * HOUR, ttlMs: HOUR, keepableUntil: NOW - HOUR },
            keepWarm: { since: NOW - 4 * HOUR, until: NOW, refreshes: 1, ended: { at, reason: `allowance`, detail: `88%` } },
        }),
    );
    expect(lineOf(el)).toBe(`Cold since ${formatClock(at)}`);
    expect(el.textContent).toContain(`Account limit`);
    expect(el.textContent).toContain(`88%`);
    expect(buttons(el)).toHaveLength(0);
});
