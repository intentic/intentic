import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { Ask, AskSource } from "@intentic/extension-api";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { defineComponent, h } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { mounting } from "../../testing/mounting";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { accessAsk, type BoardAsk, extensionAsk } from "./boardAsks";

// The cards Attention draws for what is no chat's: read where they stand, answered there, and a refusal said there.

const dismissed = jest.fn(async () => ({ requests: [] }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ members: { dismissRequest: dismissed, requests: async () => ({ requests: [] }) } }) }));
const went = jest.fn();
jest.doMock(`../../workbench/navigation/navigation`, () => ({ navigation: () => ({ push: went }) }));

const { default: AskCards } = await import("./AskCards.vue");

const opened = jest.fn();
const source: AskSource = { view: `approvals`, asks: () => [], open: opened };
const ask = (id: string, over: Partial<Ask> = {}): BoardAsk => extensionAsk({ owner: `ext`, source }, { id, facet: `actions`, kind: `Post`, title: `Post ${id}`, body: `Words of ${id}.`, ...over });

const mounted = mounting();
const mount = (props: Record<string, unknown>): HTMLElement => mounted(AskCards, props, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient }).use(PrimeVue)] });
const button = (host: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll<HTMLButtonElement>(`button`)].find((one) => (one.getAttribute(`aria-label`) ?? one.textContent ?? ``).trim().startsWith(name));
const press = async (host: HTMLElement, name: string): Promise<void> => (await waitFor(() => button(host, name) ?? Promise.reject(new Error(`no "${name}"`)))).click();

beforeEach(() => {
    jest.clearAllMocks();
    activeSandboxId.value = `a1b2c3d4e5f6`;
});

it(`opens to what is to be read, its yes last, and runs the press where it stands`, async () => {
    const yes = jest.fn(async () => undefined);
    const host = mount({ asks: [ask(`a`, { note: `Goes out in ten seconds.`, actions: [{ label: `Approve`, tone: `primary`, run: yes }, { label: `Reject`, run: async () => undefined }] })] });
    expect(host.textContent).not.toContain(`Words of a.`);
    await press(host, `Review`);
    await waitFor(() => expect(host.textContent).toContain(`Words of a.`));
    expect(host.textContent).toContain(`Goes out in ten seconds.`);
    const offered = [...host.querySelectorAll(`button`)].map((one) => one.textContent?.trim());
    expect(offered.indexOf(`Reject`)).toBeLessThan(offered.indexOf(`Approve`));
    await press(host, `Approve`);
    await waitFor(() => expect(yes).toHaveBeenCalledTimes(1));
    await press(host, `Open in full`);
    expect(opened).toHaveBeenCalledWith(`a`);
});

it(`says a refused press on the card, in its own words`, async () => {
    const host = mount({ asks: [ask(`refused`, { actions: [{ label: `Approve`, run: () => Promise.reject(new Error(`The post changed since.`)) }] })] });
    await press(host, `Review`);
    await press(host, `Approve`);
    await waitFor(() => expect(host.textContent).toContain(`The post changed since.`));
});

it(`opens one its source draws whole to that, with the source's presses in place of the host's, and no view to open`, async () => {
    const own: AskSource = { asks: () => [], card: async () => defineComponent({ props: { id: { type: String, required: true } }, setup: ({ id }) => () => h(`p`, `Whole ${id}`) }) };
    const drawn = extensionAsk({ owner: `ext`, source: own }, { id: `a`, facet: `actions`, kind: `Post`, title: `Post a`, body: `Words of a.`, actions: [{ label: `Approve`, run: async () => undefined }] });
    const host = mount({ asks: [drawn] });
    await press(host, `Review`);
    await waitFor(() => expect(host.textContent).toContain(`Whole a`));
    expect(host.textContent).not.toContain(`Words of a.`);
    expect([button(host, `Approve`), button(host, `Open in full`)]).toEqual([undefined, undefined]);
    // A board too narrow to open it in place leads to its card on a page of its own.
    const tile = mount({ asks: [drawn], fit: `tile` });
    tile.querySelector(`button`)!.click();
    expect(String(went.mock.calls.at(-1)?.[0])).toContain(`cards/ask:ext:ext:a`);
});

it(`sends a person's request to their access, or dismisses it on the card`, async () => {
    const host = mount({ asks: [accessAsk({ email: `ann@example.com`, at: 1, want: `maintainer`, place: `Secrets` }, `Asks to manage the sandbox`)] });
    await press(host, `Review`);
    expect(String(went.mock.calls[0]?.[0])).toContain(encodeURIComponent(`ann@example.com`));
    await press(host, `Dismiss`);
    await waitFor(() => expect(dismissed).toHaveBeenCalledWith({ email: `ann@example.com` }));
});

it(`stands a few at rest, all of them on a press, and every match under a search`, async () => {
    const asks = [`a`, `b`, `c`, `d`, `e`].map((id) => ask(id));
    const cards = (host: HTMLElement): number => host.querySelectorAll(`[data-board-ask-card]`).length;
    const host = mount({ asks });
    expect(cards(host)).toBe(3);
    await press(host, `2 more`);
    await waitFor(() => expect(cards(host)).toBe(5));
    // One card over the few is drawn, not folded.
    expect(cards(mount({ asks: asks.slice(0, 4) }))).toBe(4);
    expect(cards(mount({ asks, query: `Post` }))).toBe(5);
});

it(`has one press on a tile board, to where it is answered`, () => {
    const host = mount({ asks: [ask(`a`)], fit: `tile` });
    host.querySelector(`button`)!.click();
    expect(opened).toHaveBeenCalledWith(`a`);
    expect(host.querySelectorAll(`button`)).toHaveLength(1);
});
