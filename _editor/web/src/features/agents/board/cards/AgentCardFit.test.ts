// jsdom: the subject is what each fit of the card draws (boardGrid.ts `CardFit`), which only a render can show.
// Pins what a squeezed board keeps of a card: compact and mini keep the whole title and the standing's word, compact keeps
// the one press the card asks for, and a tile keeps the ring, its initials and a dot for the reader, the title in its name.
// And the search face a full or compact card wears on a filtered board: what a conversation is recognised by and why it
// matched, none of what the board is run by.
import "@intentic/testing/dom";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h } from "vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import type { CardFit } from "../view/boardGrid";

// A reader the daemon takes every press from, so the card offers what an owner sees.
jest.doMock("../../../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));

const { default: AgentCard } = await import("./AgentCard.vue");
const { router } = await import("../../../../router/index");

const NO_ATTENTION: AgentSummary[`attention`] = {
    plan: false,
    question: false,
    permission: false,
    capability: false,
    credential: false,
    conflict: false,
};

// Finished work on its branch with auto-land off, the card that asks for Land now; a long title, so a cut would show.
const TITLE = `Fix the flaky signup end-to-end test on the checkout page`;
const ready = (): FleetAgent => ({
    id: `a1`,
    status: `ready`,
    provider: `claude`,
    harness: `native`,
    branch: `agent/a1`,
    title: TITLE,
    updatedAt: 1,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
});
// A turn waiting on a permission: the card's corner says so in a word.
const asking = (): FleetAgent => ({ ...ready(), status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } });

const apps: App[] = [];
const mount = (agent: FleetAgent, fit: CardFit, query: Record<string, unknown> = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(AgentCard, { agent, fit, ...query }) });
    apps.push(app);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    return el;
};

afterEach(() => {
    for (const app of apps.splice(0)) {
        app.unmount();
    }
    document.body.innerHTML = ``;
});

const titleButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === TITLE);
const landButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => /Land now|Landing/.test(button.textContent ?? ``));

it(`keeps the whole title on a compact card, clamped to three lines rather than cut to a few letters`, () => {
    const button = titleButton(mount(ready(), `compact`));
    expect(button).not.toBeUndefined();
    expect(button?.className).toContain(`line-clamp-3`);
});

// (2026-12-21) A full card whose way on names its park says it with the press alone ("Approve"), its corner quiet; a compact
// card has no room for that press, so its corner keeps the word.
it(`keeps the standing's word and the land press on a compact card, and drops the facts line`, () => {
    const full = mount(asking(), `full`);
    const compact = mount(asking(), `compact`);
    expect(full.querySelector(`.ui-tag`)).toBeNull();
    expect(full.querySelector(`.p-button`)?.textContent?.trim()).toBe(`Approve`);
    expect(compact.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`Permission`);
    expect(full.textContent).toContain(providerLabel(`claude`));
    expect(compact.textContent).not.toContain(providerLabel(`claude`));
    expect(landButton(mount(ready(), `compact`))).not.toBeUndefined();
});

it(`keeps the title and the standing's word on a mini card, and leaves its presses to its menu`, () => {
    const card = mount(asking(), `mini`);
    expect(titleButton(card)).not.toBeUndefined();
    expect(card.querySelector(`.ui-tag`)).not.toBeNull();
    expect(landButton(mount(ready(), `mini`))).toBeUndefined();
});

it(`draws a tile card as its ring, named for the agent, with the title's initials and a dot while it asks`, () => {
    const card = mount(asking(), `tile`);
    expect(titleButton(card)).toBeUndefined();
    expect(card.querySelector(`button[aria-label*="${TITLE}"]`)).not.toBeNull();
    expect(card.querySelector(`[data-initials]`)?.textContent).toBe(`FT`);
    expect(card.querySelector(`[data-tile-ask]`)).not.toBeNull();
    expect(mount(ready(), `tile`).querySelector(`[data-tile-ask]`)).toBeNull();
});

const FOUND = { found: `hit`, query: `payment`, match: { text: `the payment form is flaky`, speaker: `user`, messages: 4 } };

it(`draws a card a query found as its title, its standing and the line it was found in, and nothing it is run by`, () => {
    for (const fit of [`full`, `compact`] as const) {
        const el = mount({ ...asking(), branch: `agent/a1` }, fit, FOUND);
        expect(titleButton(el)).not.toBeUndefined();
        expect(el.querySelector(`[data-match]`)?.textContent).toBe(`You:the payment form is flaky+3 more`);
        // What it asks is a lamp whose word is its name, so the title keeps the row.
        expect([el.querySelector(`.ui-tag`), el.querySelector(`[role="img"][aria-label="Permission"]`) !== null]).toEqual([null, true]);
        expect(el.textContent).not.toContain(providerLabel(`claude`));
        expect(el.querySelector(`[data-card-footer]`)).toBeNull();
        expect(landButton(mount(ready(), fit, FOUND))).toBeUndefined();
    }
});

it(`marks a hit in the title there, with no second line saying it again`, () => {
    const el = mount(ready(), `full`, { found: `hit`, query: `signup` });
    expect([...el.querySelectorAll(`span`)].filter((span) => span.className.includes(`bg-primary-600/30`)).map((span) => span.textContent)).toEqual([`signup`]);
    expect(el.querySelector(`[data-match]`)).toBeNull();
});

it(`steps a card back that is kept only for a child in its tray`, () => {
    expect(titleButton(mount(ready(), `full`, { ...FOUND, found: `hit` }))?.className).toContain(`text-content`);
    expect(titleButton(mount(ready(), `full`, { found: `kin`, query: `payment` }))?.className).toContain(`text-muted`);
});

it(`shows the run's own title where the query is in it and the card goes by its stack's name`, () => {
    const run = { ...ready(), origin: { automationId: `nightly-audit`, provider: `schedule` } };
    const el = mount(run, `full`, { found: `hit`, query: `signup` });
    expect(titleButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-match]`)?.textContent?.trim()).toBe(TITLE);
});
