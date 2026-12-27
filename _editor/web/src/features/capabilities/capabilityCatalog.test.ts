// Pins the catalog pane's wiring: the rail's slice read from the URL, the grid a slice, the filter and the page's level
// leave, the Connected slice's rows (synced machines included) under the same filter, and what "nothing matches" is
// judged against on each.
import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry, contributionEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import { effectScope, type EffectScope, ref } from "vue";
import { useCapabilityCatalog } from "./capabilityCatalog";
import type { ConnectionSources } from "./model/connectionRows";
import type { DeviceConnection } from "./model/deviceConnections";
import type { RailOptions } from "./model/slices";

// A connector bringing a client binary, so its grid tile carries a badge only its contribution knows about.
const SENTRY: CapabilityContribution = {
    id: `sentry`,
    kind: `cli`,
    catalog: { name: `Sentry`, category: `observability`, description: `Errors and traces.` },
    fields: [{ key: `token`, label: `Token`, secret: true }],
    env: { SENTRY_TOKEN: `\${token}` },
    skill: `skills/sentry/SKILL.md`,
    pack: `sentry-cli`,
};
const LINUX: CapabilityCatalogEntry = {
    id: `linux`,
    name: `Linux PC`,
    kind: `device`,
    category: `devices`,
    description: `Your Linux PC.`,
    fields: [{ key: `platform`, label: ``, value: `linux` }],
};
const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;
const connection = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config,
    secrets: [],
});
const SOURCES: ConnectionSources = { host: () => undefined, browser: () => undefined, phone: () => undefined, vpn: [], netdisk: [], devices: [] };
// A laptop syncing files, listed on the Linux tile it has not been connected on.
const SYNCED: DeviceConnection = {
    id: `device:rog`,
    entryId: `linux`,
    title: `rog`,
    mark: { icon: `linux` },
    detail: `Linux`,
    state: `live`,
    tone: `success`,
    rank: 3,
    note: `no command access`,
    machine: `rog`,
};

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

const catalogAt = (slice: string, filter = ``) => {
    const state = {
        entries: ref([contributionEntry(SENTRY), LINUX, catalogEntry(`vpn`), catalogEntry(`ssh`)]),
        capabilities: ref([connection(`office`, `vpn`, { provider: `wireguard` })]),
        recommendationFor: (tile: string): CapabilityRecommendation | undefined =>
            tile === `ssh` ? { entry: `ssh`, evidence: `deploy/hosts.ini`, reason: `your deploys go over SSH`, prefill: {} } : undefined,
        scope: ref(slice),
        search: ref(filter),
        sources: ref(SOURCES),
        syncOnly: ref([SYNCED]),
        contributionOf: (kind: string, id: string) => (kind === SENTRY.kind && id === SENTRY.id ? SENTRY : undefined),
        advanced: ref(true),
        machines: ref<RailOptions[`machines`]>(undefined),
    };
    const scope = effectScope();
    scopes.push(scope);
    return { state, catalog: scope.run(() => useCapabilityCatalog(state))! };
};

describe(`the rail`, () => {
    it(`describes the page as All before and after what is connected is read`, () => {
        const { state, catalog } = catalogAt(``);
        const settled = catalog.description.value;
        state.capabilities.value = [];
        state.syncOnly.value = [];
        expect(catalog.activeScope.value.key).toBe(`all`);
        expect(catalog.description.value).toBe(settled);
    });

    it(`follows the URL's slice, and reads none or an unknown one as All even while anything is connected`, () => {
        const { state, catalog } = catalogAt(`no-such-slice`);
        expect([catalog.activeScope.value.key, catalog.inCategory.value]).toEqual([`all`, false]);

        state.scope.value = ``;
        expect(catalog.activeScope.value.key).toBe(`all`);

        state.scope.value = `connected`;
        expect(catalog.activeScope.value.key).toBe(`connected`);

        state.scope.value = `devices`;
        expect(catalog.activeScope.value.label).toBe(`Your devices`);

        state.capabilities.value = [];
        state.scope.value = `connected`;
        expect(catalog.activeScope.value.key).toBe(`all`);
    });
});
