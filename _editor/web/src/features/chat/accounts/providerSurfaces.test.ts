// Every provider the contract knows must be servable by this app, walked from the spec table: unlike the daemon, the
// browser has no init check that fails loudly when a new provider is missing a tab, a readiness rule or a sign-in.
import { TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import { PROVIDER_SPECS } from "@intentic/sandbox-contract/models/provider-specs";
import { accessBadge, connectPitch, hasSignIn, providerReady } from "../../../models/providers/access";
import { accountsLoaded, noTranslatorAccounts, providerAccounts, translatorAccounts } from "../../../models/providers/providerAccounts";
import { endpointProviders, endpointsLoaded, perProvider, providerDisplayLabel, providerTabs } from "../../../models/providers/providerCatalog";

beforeEach(() => {
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = noTranslatorAccounts();
    endpointProviders.value = [];
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
});

it.each(PROVIDER_SPECS.map((spec) => [spec.id, spec] as const))(`%s has a way to be connected, and sends only once it is`, (id, spec) => {
    expect(providerTabs.find((tab) => tab.value === id)?.label).toBe(spec.accountLabel);
    expect(providerDisplayLabel(id)).not.toBe(id);
    expect(hasSignIn(id)).toBe(true);
    expect(connectPitch(id, `native`)).not.toBeUndefined();
    expect(providerReady(id)).toBe(false);
    expect(accessBadge(id)).not.toBeUndefined();

    if (spec.auth.kind === `translator`) {
        translatorAccounts.value = { ...translatorAccounts.value, [id]: [{ name: `${id}.json`, label: `an account` }] };
    } else {
        providerAccounts.value = { ...providerAccounts.value, [id]: [{ id: `a`, label: `an account`, connectedAt: 1 }] };
    }
    expect(providerReady(id)).toBe(true);
    expect(accessBadge(id)).toBeUndefined();
});

it(`offers no sign-in for what carries its own credential`, () => {
    expect([TRIAL_PROVIDER, `endpoint/my-gateway`, `some-acp-agent`].filter(hasSignIn)).toEqual([]);
});
