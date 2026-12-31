// What each fit of the card keeps (boardGrid.ts `CardFit`), and the face a card wears on a filtered board.
import "@intentic/testing/dom";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import { mounting } from "../../../../testing/mounting";
import type { CardFit } from "../view/boardGrid";

// A reader the daemon takes every press from, so the card offers what an owner sees.
jest.doMock("../../../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));

const { default: AgentCard } = await import("./AgentCard.vue");
const { router } = await import("../../../../router/index");

const TITLE = `Fix the flaky signup end-to-end test on the checkout page`;
const ready = (over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(`a1`, { title: TITLE, status: `ready`, branch: `agent/a1`, ...over });
// A turn waiting on a permission: the card's corner says so in a word.
const asking = ready({ status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } });

const onPage = mounting();
const mount = (agent: FleetAgent, fit: CardFit, query: Record<string, unknown> = {}): HTMLElement =>
    onPage(AgentCard, { agent, fit, ...query }, { plugins: [(app) => app.use(router)] });

const titled = (el: HTMLElement): boolean => [...el.querySelectorAll(`button`)].some((button) => button.textContent?.trim() === TITLE);
const lands = (el: HTMLElement): boolean => [...el.querySelectorAll(`button`)].some((button) => button.textContent?.trim() === `Apply now`);

it(`keeps the title and what it asks at every fit, and the press it asks for wherever a card has room`, () => {
    const kept = ([`full`, `compact`, `mini`, `tile`] as const).map((fit) => {
        const el = mount(asking, fit);
        // The full card says it with the press that answers it; a tile with a dot, its title in the ring's name.
        const asks = el.querySelector(`.ui-tag, .p-button, [data-tile-ask]`) !== null;
        return { fit, title: titled(el), named: el.querySelector(`[aria-label*="${TITLE}"]`) !== null, asks, land: lands(mount(ready(), fit)) };
    });
    expect(kept).toEqual([
        { fit: `full`, title: true, named: true, asks: true, land: true },
        { fit: `compact`, title: true, named: true, asks: true, land: true },
        { fit: `mini`, title: true, named: true, asks: true, land: false },
        { fit: `tile`, title: false, named: true, asks: true, land: false },
    ]);
});

it(`names the model on a compact card only where the board says another card has its title`, () => {
    const told = [undefined, `GPT-5.2`].map((model) => mount(ready({ model: `gpt-5.2` }), `compact`, { model }).querySelector(`[data-card-model]`)?.textContent);
    expect(told).toEqual([undefined, `GPT-5.2`]);
});

it(`draws a card a query found as its title, its standing and why it matched, and nothing it is run by`, () => {
    const match = { text: `the payment form is flaky`, speaker: `user`, messages: 4 };
    for (const fit of [`full`, `compact`] as const) {
        const el = mount(asking, fit, { found: `hit`, query: `payment`, match });
        expect(titled(el)).toBe(true);
        expect(el.querySelector(`[data-match]`)?.textContent).toContain(match.text);
        // What it asks is a lamp whose word is its name.
        expect(el.querySelector(`[role="img"][aria-label="Permission"]`)).not.toBeNull();
        expect(el.textContent).not.toContain(providerLabel(`claude`));
        expect(lands(mount(ready(), fit, { found: `hit`, query: `payment`, match }))).toBe(false);
    }
    // A hit in the title is lit there and said once; a stack's card, which goes by its stack's name, shows its run's title.
    expect(mount(ready(), `full`, { found: `hit`, query: `signup` }).querySelector(`[data-match]`)).toBeNull();
    const run = mount(ready({ origin: { automationId: `nightly-audit`, provider: `schedule` } }), `full`, { found: `hit`, query: `signup` });
    expect([titled(run), run.querySelector(`[data-match]`)?.textContent?.trim()]).toEqual([false, TITLE]);
});
