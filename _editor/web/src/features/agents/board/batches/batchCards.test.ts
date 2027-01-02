import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type BacklogSummary, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Findings } from "@intentic/sandbox-contract/schemas/findings";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import type { Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

const NOW = Date.now();
const list = (over: Partial<BacklogSummary> = {}): BacklogSummary => {
    const base: Omit<BacklogSummary, `standing`> = {
    id: `videos`,
    title: `Videos`,
    batch: 5,
    order: `oldest`,
    pace: { kind: `off` },
    counts: { waiting: 10, working: 0, done: 3, nothing: 7, ask: 2 },
    groups: [{ name: `Ada's channel`, waiting: 6 }, { name: `Talks`, waiting: 4 }],
    months: [{ month: `2026-11`, waiting: 10, settled: 12 }],
    batchNow: [],
    ...over,
};
    return { ...base, standing: over.standing ?? deriveStanding(base, NOW) };
};
const asked = [
    { id: `a`, title: `Try the new codec`, note: `It doubles the upload time. Worth it?`, at: 1, state: `ask` as const, tries: 0 },
    { id: `b`, title: `Subtitle every video`, at: 2, state: `ask` as const, tries: 0 },
];
const waiting = [
    { id: `w1`, title: `Stream the export`, group: `Talks`, detail: `Theirs runs out of memory.`, url: `https://example.com/1`, at: 3, state: `waiting` as const, tries: 0 },
    { id: `w2`, title: `Read the locale`, at: 4, state: `waiting` as const, tries: 0 },
    { id: `w3`, title: `Retry the webhook`, at: 5, state: `waiting` as const, tries: 0 },
    { id: `w4`, title: `Sign the image`, at: 6, state: `waiting` as const, tries: 0 },
];
const found: Findings = {
    start: { kind: `nightly`, at: `02:00` },
    nextAt: NOW + 5 * 3_600_000,
    waiting: [
        { id: `f1`, title: `Refund goes out twice`, since: NOW - 3_600_000, source: `inbox`, left: false },
        { id: `f2`, title: `Typo on the returns page`, since: NOW - 7_200_000, source: `inbox`, left: true },
    ],
};

const rpc = {
    list: jest.fn(async () => ({ backlogs: [list()] })),
    items: jest.fn(async () => ({ items: asked, total: asked.length })),
    pace: jest.fn(async () => list()),
    answer: jest.fn(async () => ({ settled: [], unknown: [] })),
    found: jest.fn(async () => found),
    leave: jest.fn(async () => found),
    now: jest.fn(async () => ({ ...found, waiting: [] })),
};
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({
        backlogs: { list: rpc.list, items: rpc.items, pace: rpc.pace, answer: rpc.answer },
        findings: { list: rpc.found, leave: rpc.leave, now: rpc.now },
    }),
}));

let mayPress = true;
jest.doMock(`../../../../client/sandbox/access/useAccess`, () => ({ useAccess: () => ({ can: () => mayPress }) }));

const { default: BacklogCard } = await import("./BacklogCard.vue");
const { default: BacklogAskCard } = await import("./BacklogAskCard.vue");
const { default: FindingsCard } = await import("./FindingsCard.vue");
const { default: ScheduledCard } = await import("./ScheduledCard.vue");

const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const mounted = mounting();
const mount = (component: Component, props: Record<string, unknown>): HTMLElement =>
    mounted(component, props, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient }).use(PrimeVue).use(router)] });
const press = async (host: HTMLElement, name: string): Promise<void> => {
    const pressed = await waitFor(() => {
        const one = [...host.querySelectorAll<HTMLElement>(`button`)].find((button) => (button.getAttribute(`aria-label`) ?? button.textContent ?? ``).trim().startsWith(name));
        expect(one).toBeDefined();
        return one!;
    });
    pressed.click();
};

beforeEach(() => {
    localStorage.clear();
    activeSandboxId.value = `shop`;
    mayPress = true;
    jest.clearAllMocks();
    queryClient.clear();
    queryClient.setQueryData(rpcKey(`backlogs.list`), { backlogs: [list()] });
    queryClient.setQueryData(rpcKey(`backlogs.items`, { id: `videos`, state: `ask`, limit: 200 }), { items: asked, total: asked.length });
    for (const limit of [3, 10]) {
        queryClient.setQueryData(rpcKey(`backlogs.items`, { id: `videos`, state: `waiting`, limit }), { items: waiting.slice(0, limit), total: waiting.length });
    }
    queryClient.setQueryData(rpcKey(`findings.list`), found);
});

it(`sets the pace a press names, and opens as a row before it shows any`, async () => {
    const host = mount(BacklogCard, { backlog: list(), row: true, now: NOW });
    expect(host.textContent).not.toContain(`Keep going`);
    await press(host, `Videos`);
    await press(host, `Keep going`);
    await waitFor(() => expect(rpc.pace).toHaveBeenCalledWith({ id: `videos`, pace: { kind: `going` } }));
    await press(host, `Daily`);
    await waitFor(() => expect(rpc.pace).toHaveBeenLastCalledWith({ id: `videos`, pace: { kind: `daily`, at: `08:00` } }));
});

it(`lists what a list takes next as drafts to read, and none of them can be edited`, async () => {
    const host = mount(BacklogCard, { backlog: list(), row: true, now: NOW });
    await waitFor(() => expect(host.textContent).toContain(`Stream the export`));
    expect(host.textContent).not.toContain(`Sign the image`);
    await press(host, `Stream the export`);
    await waitFor(() => expect(host.querySelector(`[data-draft-read]`)?.textContent).toContain(`Theirs runs out of memory.`));
    expect(host.querySelector<HTMLAnchorElement>(`[data-draft-read] a`)?.href).toBe(`https://example.com/1`);
    expect(host.querySelectorAll(`input, textarea, [contenteditable]`)).toHaveLength(0);
    await press(host, `7 more`);
    await waitFor(() => expect(host.textContent).toContain(`Sign the image`));
});

it(`names the runs automations have booked, the first few until it is opened`, async () => {
    const runs = [`a`, `b`, `c`, `d`].map((id, index) => ({ id, title: `run-${id}`, words: { text: `Do ${id}.`, markdown: true }, at: NOW + (index + 1) * 600_000, checks: index === 1 }));
    const host = mount(ScheduledCard, { runs, now: NOW });
    expect([host.textContent?.includes(`4 scheduled runs`), host.textContent?.includes(`run-c`), host.textContent?.includes(`run-d`)]).toEqual([true, true, false]);
    expect(host.textContent).toContain(`checks in 20m`);
    await press(host, `run-a`);
    await waitFor(() => expect(host.querySelector(`[data-draft-read]`)?.textContent).toContain(`Do a.`));
    await press(host, `4 scheduled runs`);
    await waitFor(() => expect(host.textContent).toContain(`run-d`));
});

it(`says a refused pace on the card`, async () => {
    rpc.pace.mockRejectedValueOnce(new Error(`The computer is asleep.`));
    const host = mount(BacklogCard, { backlog: list(), now: NOW });
    expect(host.textContent).not.toContain(`Keep going`);
    await press(host, `Videos`);
    await press(host, `Keep going`);
    await waitFor(() => expect(host.querySelector(`[role="alert"]`)?.textContent).toContain(`The computer is asleep.`));
});

it(`folds a running batch to its counts until opened, keeps that fold, and opens its chat from inside`, async () => {
    const opened = jest.fn();
    const batchNow = [{ id: `x`, title: `Fix login crash`, state: `done` as const }, { id: `y`, title: `Add export button`, state: `working` as const }];
    const backlog = list({ batchNow, conversationId: `c1`, pace: { kind: `going` } });
    const host = mount(BacklogCard, { backlog, now: NOW, onOpen: opened });
    expect(host.textContent).toContain(`1 of 2`);
    expect(host.textContent).toContain(`3 done`);
    expect(host.textContent).not.toContain(`Fix login crash`);
    expect(host.textContent).not.toContain(`Keep going`);
    await press(host, `Videos`);
    expect(opened.mock.calls).toEqual([]);
    expect(host.textContent).toContain(`Fix login crash`);
    expect(host.textContent).toContain(`Keep going`);
    await press(host, `Open its chat`);
    expect(opened).toHaveBeenCalledWith(`c1`);

    // A second card for the same list finds it left open, and shutting it is remembered too.
    const again = mount(BacklogCard, { backlog, now: NOW });
    expect(again.textContent).toContain(`Fix login crash`);
    await press(again, `Videos`);
    const third = mount(BacklogCard, { backlog, now: NOW });
    expect(third.textContent).not.toContain(`Fix login crash`);
});

it(`shows a held batch as held with its session's next time or waiting-for-you words, and no running count`, () => {
    const items = [{ id: `x`, title: `Fix login crash`, state: `working` as const }, { id: `y`, title: `Add export button`, state: `working` as const }];
    const batch = list({ batchNow: items });
    const timed = mount(BacklogCard, {
        backlog: { ...batch, standing: { kind: `held`, settled: 0, of: 2, next: { kind: `rerun`, at: NOW + 2 * 3_600_000 } } },
        row: true,
        now: NOW,
    });
    expect(timed.textContent).not.toContain(`0 of 2`);
    expect(timed.textContent ?? ``).toMatch(/\d{1,2}:\d{2}|\d+\s*(m|h)/u);

    const unbooked = mount(BacklogCard, {
        backlog: { ...batch, standing: { kind: `held`, settled: 0, of: 2 } },
        row: true,
        now: NOW,
    });
    expect(unbooked.textContent).toContain(`waiting for you`);
    expect(unbooked.textContent).not.toContain(`0 of 2`);
});

it(`leads to the chat by its address where the card stands on a page of its own`, async () => {
    const backlog = list({ conversationId: `c1` });
    const whole = mount(BacklogCard, { backlog, row: true, now: NOW, alone: true });
    const asks = mount(BacklogAskCard, { backlog, alone: true });
    for (const host of [whole, asks]) {
        await waitFor(() => expect([...host.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`)).filter((to) => to?.endsWith(`/agents/c1`))).toHaveLength(1));
    }
    // On the board the chat opens beside it, so there the same place is a press.
    expect(mount(BacklogAskCard, { backlog }).querySelector(`a[href$="/agents/c1"]`)).toBeNull();
});

it(`answers one question, or all of them at once`, async () => {
    const host = mount(BacklogAskCard, { backlog: list() });
    await press(host, `Leave it: Try the new codec`);
    await waitFor(() => expect(rpc.answer).toHaveBeenLastCalledWith({ id: `videos`, items: [`a`], go: false }));
    await waitFor(() => expect(host.querySelector<HTMLButtonElement>(`button:disabled`)).toBeNull());
    await press(host, `Do all`);
    await waitFor(() => expect(rpc.answer).toHaveBeenLastCalledWith({ id: `videos`, items: [`a`, `b`], go: true }));
});

it(`leaves a finding out of tonight, takes one back in, and starts the rest now`, async () => {
    const host = mount(FindingsCard, { findings: found, now: NOW });
    expect(host.textContent).toContain(`1 finding`);
    await press(host, `1 finding`);
    await press(host, `Leave out: Refund goes out twice`);
    await waitFor(() => expect(rpc.leave).toHaveBeenLastCalledWith({ id: `f1`, left: true }));
    await press(host, `Take back in: Typo`);
    await waitFor(() => expect(rpc.leave).toHaveBeenLastCalledWith({ id: `f2`, left: false }));
    await press(host, `Start now`);
    await waitFor(() => expect(rpc.now).toHaveBeenCalled());
});

it(`shows a reader who may not press what stands where, and no press`, async () => {
    mayPress = false;
    const asks = mount(BacklogAskCard, { backlog: list() });
    await waitFor(() => expect(asks.textContent).toContain(`Subtitle every video`));
    const card = mount(BacklogCard, { backlog: list(), now: NOW });
    expect([asks.textContent?.includes(`Do all`), card.textContent?.includes(`Keep going`), card.textContent?.includes(`10 left`)]).toEqual([false, false, true]);
});
