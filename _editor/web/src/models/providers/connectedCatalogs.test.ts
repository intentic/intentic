// (2026-12-31) The catalogs a preset is worked out from, asked for by a page that may open before the accounts are known:
// every load of the page at its own address, and every one after a rebuild. Asked once as it opened, no provider was
// connected yet, so nothing was asked and the ladder stood on the one or two catalogs something else had read.
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { nextTick } from "vue";
import { inSetup } from "../../testing/inSetup";
import { accountsLoaded, noTranslatorAccounts, providerAccounts, translatorAccounts } from "./providerAccounts";
import { answeredCatalogs, type CatalogLoadState, DEMAND_RETRY_MS, perProvider, providerModels, providerModelsState, readCatalogsWith } from "./providerCatalog";
import { catalogsReading, unreadProviders, useConnectedCatalogs } from "./roleModel";

// The loader as a demand reaches it: it records who was asked for, and `answer` is that read landing.
const reads: AgentProvider[] = [];
const says = (provider: AgentProvider, state: CatalogLoadState): void => {
    providerModelsState.value = { ...providerModelsState.value, [provider]: state };
};
const answer = async (provider: AgentProvider, state: "loaded" | "error"): Promise<void> => {
    says(provider, state);
    answeredCatalogs.value = new Set([...answeredCatalogs.value, provider]);
    if (state === `loaded`) {
        providerModels.value = { ...providerModels.value, [provider]: [{ label: provider, value: `${provider}-1` }] };
    }
    await settle();
};
const settle = async (): Promise<void> => {
    await nextTick();
    await Promise.resolve();
};

const account = (id: string): OauthAccount => ({ id, label: id, connectedAt: 1 });
const signIn = async (): Promise<void> => {
    providerAccounts.value = { ...providerAccounts.value, claude: [account(`claude`)], devin: [account(`devin`)] };
    translatorAccounts.value = { ...noTranslatorAccounts(), codex: [{ name: `team.json`, label: `team` }] };
    accountsLoaded.value = true;
    await settle();
};

// Each test an hour on, since a provider just asked for is not asked for again, whichever test asked.
let now = 1_800_000_000_000;
let stop: (() => void) | undefined;
const open = async (wanted?: () => boolean): Promise<void> => {
    ({ stop } = inSetup(() => useConnectedCatalogs(wanted)));
    await settle();
};

beforeEach(() => {
    jest.useFakeTimers();
    now += 3_600_000;
    jest.setSystemTime(now);
    readCatalogsWith((provider) => {
        reads.push(provider);
        says(provider, `loading`);
    });
});

afterEach(() => {
    stop?.();
    stop = undefined;
    jest.useRealTimers();
    reads.length = 0;
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = noTranslatorAccounts();
    accountsLoaded.value = false;
    providerModels.value = perProvider(() => []);
    providerModelsState.value = perProvider(() => `idle` as const);
    answeredCatalogs.value = new Set();
});

it(`reads every connected provider's catalog once the accounts land, on a page opened before they did`, async () => {
    await open();
    expect(reads).toEqual([]);

    await signIn();
    expect(reads.toSorted()).toEqual([`claude`, `codex`, `devin`]);
});

it(`is still reading until each connected provider has answered, and a list read again is not a first read`, async () => {
    await open();
    expect(catalogsReading.value).toBe(true);
    await signIn();
    await answer(`claude`, `loaded`);
    await answer(`codex`, `loaded`);
    expect(catalogsReading.value).toBe(true);
    await answer(`devin`, `loaded`);
    expect(catalogsReading.value).toBe(false);

    // The picker reads every list again as it opens, over the rows it was opened from.
    says(`devin`, `loading`);
    expect(catalogsReading.value).toBe(false);
});

it(`stops waiting on a catalog that could not be read, names its provider, and asks again by itself`, async () => {
    await open();
    await signIn();
    await answer(`claude`, `loaded`);
    await answer(`codex`, `loaded`);
    await answer(`devin`, `error`);
    expect(catalogsReading.value).toBe(false);
    expect(unreadProviders.value).toEqual([`devin`]);
    expect(reads.filter((provider) => provider === `devin`)).toHaveLength(1);

    jest.advanceTimersByTime(DEMAND_RETRY_MS);
    await settle();
    expect(reads.filter((provider) => provider === `devin`)).toHaveLength(2);
    await answer(`devin`, `loaded`);
    expect(unreadProviders.value).toEqual([]);
});

it(`asks for nothing until it is wanted`, async () => {
    await open(() => false);
    await signIn();
    expect(reads).toEqual([]);
});
