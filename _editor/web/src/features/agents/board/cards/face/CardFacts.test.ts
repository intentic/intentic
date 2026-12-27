import "@intentic/testing/dom";
import { shallowRef } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import { endpointProviders } from "../../../../../models/providers/providerCatalog";
import { fleetAgent } from "../../../../../testing/fleetAgent";
import { mounting } from "../../../../../testing/mounting";
import { cardSetup } from "../../session/laneUsual";
import CardFacts from "./CardFacts.vue";
import { CUT_ORDER, type FactCut } from "./factCuts";

const onPage = mounting();
const KEYS = [
    { id: `endpoint/work`, label: `Work key`, kind: `endpoint` as const },
    { id: `endpoint/client`, label: `Client key`, kind: `endpoint` as const },
];
beforeEach(() => {
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc`, label: `ada@acme.dev`, connectedAt: 1 }] };
});
afterEach(() => {
    endpointProviders.value = [];
});

const mount = (over: Partial<FleetAgent>, taken: readonly FactCut[], props: object = {}): HTMLElement =>
    onPage(CardFacts, { ...props, agent: fleetAgent(`a1`, { model: `claude-opus-5-6`, account: `acc`, ...over }), receipt: false, cuts: { taken: shallowRef(new Set(taken)) } });
// What still stands on the line: everything but the forms put out of it.
const standing = (el: HTMLElement): string => {
    const line = el.cloneNode(true) as HTMLElement;
    for (const out of line.querySelectorAll(`[data-cut-out]`)) {
        out.remove();
    }
    return line.textContent?.replaceAll(/\s+/g, ` `).trim() ?? ``;
};

it(`gives up the login last and whole, the model down to a mark that still names it`, () => {
    const agent = { branch: `agent/otter-k7mq`, runner: `omen`, diff: { files: 1, insertions: 3, deletions: 1 } };
    expect(standing(mount(agent, []))).toContain(`Opus 5.6`);
    const cut = mount(agent, CUT_ORDER.slice(0, -1));
    expect(standing(cut)).toBe(`ada`);
    const all = mount(agent, CUT_ORDER);
    expect([standing(all), all.querySelector(`[data-card-login]`)?.hasAttribute(`data-cut-out`)]).toEqual([``, true]);
    expect(cut.querySelector(`[role="img"][aria-label="Claude Opus 5.6"]`)?.hasAttribute(`data-model-tier`)).toBe(true);
});

it(`gives up an API key's name only where it is the sandbox's one key`, () => {
    const named = [1, 2].map((keys) => {
        endpointProviders.value = KEYS.slice(0, keys);
        return standing(mount({ provider: `endpoint/work`, account: undefined }, [`key`]));
    });
    expect(named.map((line) => line.includes(`Work key`))).toEqual([false, true]);
});

it(`leaves out what its lane's header says for it, and says what differs in the title's ink`, () => {
    const usual = cardSetup({ provider: `claude`, model: `claude-opus-5-6`, account: `acc` }, undefined);
    const lines = [{}, { model: `claude-sonnet-5` }, { model: `claude-opus-5-6`, account: `gone` }].map((over) => mount({ branch: `agent/otter-k7mq`, ...over }, [], { usual }));
    expect(lines.map(standing)).toEqual([`otter-k7mq`, `Sonnet 5otter-k7mq`, `Opus 5.6otter-k7mq`]);
    expect(lines.map((line) => line.querySelector(`.text-content`)?.textContent?.trim())).toEqual([undefined, `Sonnet 5`, undefined]);
});
