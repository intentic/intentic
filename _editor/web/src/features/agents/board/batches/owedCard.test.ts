import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { InboxFinding, InboxSource } from "@intentic/extension-api";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import type { Component } from "vue";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { queryClient } from "../../../../lib/queryPersistence";
import { mounting } from "../../../../testing/mounting";
import type { InboxRow } from "../../../inbox/inboxSources";

// The board's one card of the problems that wait on the reader: read, opened and pressed where it stands.

const went = jest.fn();
jest.doMock(`../../../../workbench/navigation/navigation`, () => ({ navigation: () => ({ push: went }) }));
const { default: OwedCard } = await import("./OwedCard.vue");
const { default: WaitRows } = await import("./WaitRows.vue");

const opened = jest.fn();
const fix = jest.fn(async (_id: string, _press: unknown) => undefined);
const done = jest.fn(async (_id: string) => undefined);
const source: InboxSource = { view: `forge-inbox`, findings: () => [], open: opened, fix, done };
const row = (id: string, over: Partial<InboxFinding> = {}): InboxRow => ({ key: id, owner: `forge`, source, finding: { id, facet: `forge`, title: `Problem ${id}`, move: `you`, severity: `warning`, ...over } });

const mounted = mounting();
const mount = (props: Record<string, unknown>, card: Component = OwedCard): HTMLElement => mounted(card, { now: Date.now(), ...props }, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient }).use(PrimeVue)] });
const button = (host: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll<HTMLButtonElement>(`button`)].find((one) => (one.getAttribute(`aria-label`) ?? one.textContent ?? ``).trim().startsWith(name));
const press = async (host: HTMLElement, name: string): Promise<void> => (await waitFor(() => button(host, name) ?? Promise.reject(new Error(`no "${name}"`)))).click();
const drawn = (host: HTMLElement): number => host.querySelectorAll(`[data-board-owed-row]`).length;

beforeEach(() => {
    jest.clearAllMocks();
    activeSandboxId.value = `a1b2c3d4e5f6`;
});

it(`stands a few at rest under how many there are, more on a press, and every match under a search`, async () => {
    const rows = [`a`, `b`, `c`, `d`, `e`].map((id) => row(id));
    const host = mount({ rows });
    expect(host.textContent).toContain(`5 findings`);
    expect(drawn(host)).toBe(3);
    await press(host, `2 more`);
    await waitFor(() => expect(drawn(host)).toBe(5));
    await press(host, `Show fewer`);
    await waitFor(() => expect(drawn(host)).toBe(3));
    expect(drawn(mount({ rows, query: `Problem` }))).toBe(5);
});

// The Agents tile counts the card as one, so it carries the one lit tag its neighbours in the lane do, and its name is no number.
it(`is named for the Inbox, how many it holds said as what waits on the reader`, () => {
    const host = mount({ rows: [row(`a`), row(`b`)] });
    expect(button(host, `Inbox`)?.querySelector(`.ui-tag-lit`)?.textContent?.trim()).toBe(`2 findings`);
});

// A bump there is always one of is no reason for a light: not on the panel it waits on, nor where a search brings it up.
it(`lights nothing over what can wait, on its own panel or as a search's only match`, async () => {
    const bump = row(`bump`, { severity: `info` });
    const panel = mount({ rows: [bump, row(`b`, { severity: `info` }), row(`c`, { severity: `info` }), row(`d`, { severity: `info` })] }, WaitRows);
    expect([drawn(panel), panel.querySelectorAll(`.ui-tag-lit`).length]).toEqual([3, 0]);
    await press(panel, `1 more`);
    await waitFor(() => expect(drawn(panel)).toBe(4));

    const found = mount({ rows: [bump], query: `Problem` });
    expect([found.querySelectorAll(`.ui-tag-lit, .session-card-attention`).length, found.textContent?.includes(`1 finding`)]).toEqual([0, true]);
    expect(mount({ rows: [row(`a`), bump], query: `Problem` }).querySelectorAll(`.ui-tag-lit`).length).toBe(1);
});

it(`opens a finding on its source's board, and its name the Inbox`, async () => {
    const host = mount({ rows: [row(`a`)] });
    await press(host, `Problem a`);
    expect(opened).toHaveBeenCalledWith(`a`);
    await press(host, `Inbox`);
    expect(String(went.mock.calls[0]?.[0])).toContain(`/ext/inbox`);
});

it(`puts an agent on one or takes it away where it stands, and says a refused press in its own words`, async () => {
    const host = mount({ rows: [row(`a`, { fix: { label: `Investigate` } }), row(`b`, { done: { label: `Mark fixed` } })] });
    await press(host, `Investigate`);
    await waitFor(() => expect(fix).toHaveBeenCalledWith(`a`, {}));
    await press(host, `Mark fixed`);
    await waitFor(() => expect(done).toHaveBeenCalledWith(`b`));

    fix.mockRejectedValueOnce(new Error(`That run is gone.`));
    const refused = mount({ rows: [row(`c`, { fix: { label: `Investigate` } })] });
    await press(refused, `Investigate`);
    await waitFor(() => expect(refused.textContent).toContain(`That run is gone.`));
});

it(`shows the opening of the step an agent left, and the whole of it with why on a press`, async () => {
    const step = `Add the DNS record at the registrar. It is the TXT one, under _acme.`;
    const agent = { conversationId: `c`, stance: `needs-you`, label: `Your step` } as const;
    const host = mount({ rows: [row(`a`, { where: `web`, owes: step, agent, outcome: { step, why: `The domain is new.` } })] });
    const line = button(host, `Your step · Add the DNS record`);
    expect(line?.getAttribute(`aria-expanded`)).toBe(`false`);
    expect(host.textContent).not.toMatch(/under _acme|The domain is new/u);
    line?.click();
    await waitFor(() => expect(button(host, `Your step`)?.getAttribute(`aria-expanded`)).toBe(`true`));
    expect(host.textContent).toMatch(/under _acme\..*The domain is new\./u);
});

it(`names a finding as a session is named, what it is about strong, and under a search by the words its source wrote`, () => {
    const rows = [row(`a`, { title: `test fails on main`, short: { subject: `test`, detail: `fails on main in web` } })];
    const named = (host: HTMLElement) => host.querySelector(`[data-title-short]`)?.textContent?.replaceAll(/\s+/gu, ` `).trim();
    expect(named(mount({ rows }))).toBe(`test fails on main in web`);
    const searched = mount({ rows, query: `fails` });
    expect([named(searched), searched.textContent?.includes(`test fails on main`)]).toEqual([undefined, true]);
});
