import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { accountsLoaded, providerAccounts } from "../../providers/providerAccounts";
import { endpointProviders, endpointsLoaded } from "../../providers/providerCatalog";
import { type ElsewhereFacts, sameModelElsewhere, sameModelElsewhereOf, sameRelease } from "./sameModelElsewhere";

// The chat on an Anthropic key that ran dry offered "another model" while Opus 5.5 served on the owner's Claude sign-ins
// (2026-12-19). The way on is the same model there, for as long as a turn there would be served.

const KEY: AgentProvider = `endpoint/anthropic`;
const facts = (over: Partial<ElsewhereFacts> = {}): ElsewhereFacts => ({
    family: `claude`,
    runnable: () => true,
    options: () => [`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`],
    serves: () => true,
    ...over,
});

describe(`sameModelElsewhereOf`, () => {
    it(`offers the same model on the sign-in a key is filed under, while a turn there would be served`, () => {
        expect(sameModelElsewhereOf(`claude-opus-5-5`, facts())).toEqual({ provider: `claude`, model: `claude-opus-5-5` });
    });

    it(`offers nothing once the sign-in cannot serve, and again once it can`, () => {
        let room = false;
        const live = facts({ serves: () => room });
        expect(sameModelElsewhereOf(`claude-opus-5-5`, live)).toBeUndefined();
        room = true;
        expect(sameModelElsewhereOf(`claude-opus-5-5`, live)).toEqual({ provider: `claude`, model: `claude-opus-5-5` });
    });

    // Never onto per-token billing the chat was not already on: from a sign-in there is no family to go to.
    it(`offers nothing from a selection that is not a key`, () => {
        expect(sameModelElsewhereOf(`claude-opus-5-5`, facts({ family: undefined }))).toBeUndefined();
    });

    it(`offers nothing where the sign-in is not the person's to run on, or does not list the model`, () => {
        expect(sameModelElsewhereOf(`claude-opus-5-5`, facts({ runnable: (provider) => provider === KEY }))).toBeUndefined();
        expect(sameModelElsewhereOf(`claude-opus-4-8`, facts())).toBeUndefined();
        expect(sameModelElsewhereOf(``, facts())).toBeUndefined();
    });

    it(`asks the sign-in about the model under the sign-in's own id`, () => {
        const asked: string[] = [];
        const serves = (_provider: AgentProvider, model: string): boolean => {
            asked.push(model);
            return true;
        };
        sameModelElsewhereOf(`claude-opus-5-5`, facts({ serves }));
        expect(asked).toEqual([`claude-opus-5-5`]);
    });
});

describe(`sameRelease`, () => {
    it(`finds the same id, else the same family and version under the catalog's own id, else nothing`, () => {
        expect(sameRelease([`claude-opus-5-5`], `claude-opus-5-5`)).toBe(`claude-opus-5-5`);
        expect(sameRelease([`claude-opus-5-20260201`, `claude-opus-4-5-20251101`], `claude-opus-5`)).toBe(`claude-opus-5-20260201`);
        expect(sameRelease([`claude-opus-5-20260201`], `claude-opus-6`)).toBeUndefined();
        expect(sameRelease([`claude-sonnet-5-5`], `claude-opus-5-5`)).toBeUndefined();
    });
});

// Over the window's own stores, as the press reads them: the key filed under Claude, and the Claude sign-ins' readings.
describe(`sameModelElsewhere`, () => {
    const reading = (percent: number) => ({
        measuredAt: Date.now(),
        groups: [
            {
                id: `plan`,
                gates: `all` as const,
                windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: percent, resetsAt: Math.floor(Date.now() / 1_000) + 86_400, gates: `all` as const }],
            },
        ],
    });
    const kept = { providers: providerAccounts.value, endpoints: endpointProviders.value };
    beforeEach(() => {
        endpointProviders.value = [{ id: KEY, label: `Anthropic`, kind: `endpoint`, beside: `claude` }];
        endpointsLoaded.value = true;
        accountsLoaded.value = true;
    });
    afterEach(() => {
        providerAccounts.value = kept.providers;
        endpointProviders.value = kept.endpoints;
    });

    it(`follows the sign-ins' readings: offered while one has room, gone once every one is spent`, () => {
        providerAccounts.value = { ...kept.providers, claude: [{ id: `max`, label: `Claude Max`, connectedAt: 0, usage: reading(40) }] };
        expect(sameModelElsewhere(KEY, `claude-opus-5-5`)).toEqual({ provider: `claude`, model: `claude-opus-5-5` });
        providerAccounts.value = { ...kept.providers, claude: [{ id: `max`, label: `Claude Max`, connectedAt: 0, usage: reading(100) }] };
        expect(sameModelElsewhere(KEY, `claude-opus-5-5`)).toBeUndefined();
    });

    it(`offers nothing with no sign-in connected, nor from the sign-in itself`, () => {
        providerAccounts.value = { ...kept.providers, claude: [] };
        expect(sameModelElsewhere(KEY, `claude-opus-5-5`)).toBeUndefined();
        providerAccounts.value = { ...kept.providers, claude: [{ id: `max`, label: `Claude Max`, connectedAt: 0, usage: reading(40) }] };
        expect(sameModelElsewhere(`claude`, `claude-opus-5-5`)).toBeUndefined();
    });
});
