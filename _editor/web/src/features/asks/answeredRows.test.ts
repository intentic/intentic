import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, h } from "vue";
import { mounting } from "../../testing/mounting";
import type { AnsweredRow } from "./answeredAsks";

// What came of a person's yes, as the board lists it: a few at rest, all on a press, and each opening in place to its
// source's own card, one at a time.

const { default: AheadCard } = await import("../agents/board/batches/AheadCard.vue");
const { default: SettledRows } = await import("../agents/board/batches/SettledRows.vue");

const HOUR = 3_600_000;
const NOW = Date.now();
const entry: AnsweredRow["entry"] = {
    owner: `posts`,
    source: { asks: () => [], card: async () => defineComponent({ props: { id: { type: String, required: true } }, setup: ({ id }) => () => h(`p`, `Whole ${id}`) }) },
};
const row = (id: string, over: Partial<AnsweredRow["ask"]> = {}): AnsweredRow => ({ key: `posts:${id}`, entry, icon: `send`, ask: { id, title: `Post ${id}`, ...over } });
const rows = (count: number): readonly AnsweredRow[] => Array.from({ length: count }, (_, index) => row(`${index}`, { at: NOW - index * HOUR }));

const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const mounted = mounting();
const mount = (component: Parameters<typeof mounted>[0], props: Record<string, unknown>): HTMLElement => mounted(component, { now: NOW, ...props }, { plugins: [(app) => app.use(PrimeVue).use(router)] });
const press = (host: HTMLElement, name: string): void => {
    const one = [...host.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => (button.textContent ?? ``).trim().startsWith(name));
    expect(one).toBeDefined();
    one!.click();
};
const listed = (host: HTMLElement): number => host.querySelectorAll(`[data-answered-ask]`).length;

it(`opens a line to its source's card where it stands, one at a time, and shuts it on a second press`, async () => {
    const host = mount(SettledRows, { rows: rows(3) });
    press(host, `Post 0`);
    await waitFor(() => expect(host.textContent).toContain(`Whole 0`));
    press(host, `Post 1`);
    await waitFor(() => expect(host.textContent).toContain(`Whole 1`));
    expect(host.textContent).not.toContain(`Whole 0`);
    press(host, `Post 1`);
    await waitFor(() => expect(host.textContent).not.toContain(`Whole 1`));
});

it(`lists the last ten done and brings more on a press, and all of them down to the one it is opened at`, async () => {
    const host = mount(SettledRows, { rows: rows(25) });
    expect(listed(host)).toBe(10);
    press(host, `15 more`);
    await waitFor(() => expect(listed(host)).toBeGreaterThan(10));
    const at = mount(SettledRows, { rows: rows(25), row: `posts:14` });
    expect(listed(at)).toBe(15);
    await waitFor(() => expect(at.textContent).toContain(`Whole 14`));
});

it(`says when the next goes, or how it stands, over a few of what is still to happen`, async () => {
    const ahead = [row(`first`, { says: `Next in line` }), ...Array.from({ length: 5 }, (_, index) => row(`later-${index}`, { at: NOW + (index + 1) * HOUR }))];
    const host = mount(AheadCard, { rows: ahead });
    expect(host.textContent).toContain(`6 approved posts & actions`);
    expect(host.textContent?.match(/Next in line/gu)).toHaveLength(2);
    const few = listed(host);
    expect(few).toBeLessThan(6);
    press(host, `${6 - few} more`);
    await waitFor(() => expect(listed(host)).toBe(6));
});
