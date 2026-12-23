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
        reading: ref(false),
    };
    const scope = effectScope();
    scopes.push(scope);
    return { state, catalog: scope.run(() => useCapabilityCatalog(state))! };
};
const labels = (groups: readonly { readonly label: string }[]): string[] => groups.map((group) => group.label);

describe(`the rail`, () => {
    it(`offers the slices the tiles fill, and lands on the one the URL names`, () => {
        const { catalog } = catalogAt(`servers`);

        expect(catalog.pinnedScopes.value.map((scope) => scope.key)).toEqual([`connected`, `recommended`]);
        expect(catalog.allScope.value.key).toBe(`all`);
        expect(catalog.categoryScopes.value.map((scope) => scope.key)).toEqual([`observability`, `devices`, `servers`]);
        expect([catalog.activeScope.value.key, catalog.inCategory.value]).toEqual([`servers`, true]);
        expect(catalog.description.value).toBe(`Give the agent remote machines over SSH, private networks over VPN, and the disks on them.`);
    });

    it(`describes the page as Connected while what is connected is still being read, and keeps the words once it is`, () => {
        const { state, catalog } = catalogAt(``);
        const settled = catalog.description.value;
        state.reading.value = true;
        state.capabilities.value = [];
        state.syncOnly.value = [];
        expect(catalog.activeScope.value.key).toBe(`all`);
        expect(catalog.description.value).toBe(settled);
    });

    it(`follows the URL's slice, and reads none or an unknown one as Connected while anything is connected`, () => {
        const { state, catalog } = catalogAt(`no-such-slice`);
        expect([catalog.activeScope.value.key, catalog.inCategory.value]).toEqual([`connected`, false]);

        state.scope.value = ``;
        expect(catalog.activeScope.value.key).toBe(`connected`);

        state.scope.value = `devices`;
        expect(catalog.activeScope.value.label).toBe(`Your devices`);

        state.capabilities.value = [];
        state.scope.value = `connected`;
        expect(catalog.activeScope.value.key).toBe(`all`);
    });

    it(`pins the Devices board for a reader it is offered to`, () => {
        const { state, catalog } = catalogAt(`all`);
        expect(catalog.pinnedScopes.value.some((scope) => scope.key === `machines`)).toBe(false);

        // Offered, and not yet counted: a row with no number, never a row that says none.
        state.machines.value = { count: undefined };
        expect(catalog.pinnedScopes.value.map((scope) => [scope.key, scope.total])).toContainEqual([`machines`, undefined]);

        state.machines.value = { count: 2 };
        expect(catalog.pinnedScopes.value.map((scope) => [scope.key, scope.total])).toEqual([
            [`connected`, 1],
            [`machines`, 2],
            [`recommended`, 1],
        ]);
    });
});

describe(`the grid`, () => {
    it(`shows the slice's tiles under their headings, narrowed by the filter`, () => {
        const { state, catalog } = catalogAt(`all`);
        expect(labels(catalog.groupedCatalog.value)).toEqual([`Observability`, `Your devices`, `Servers`]);

        state.search.value = `SSH`;
        expect(catalog.groupedCatalog.value.map((group) => [group.label, group.entries.map((tile) => tile.entry.id)])).toEqual([
            [`Servers`, [`ssh`]],
        ]);
        expect(catalog.nothingMatches.value).toBe(false);

        state.search.value = `stripe`;
        expect(catalog.nothingMatches.value).toBe(true);
    });

    // Simple lists fewer kinds to add; a filter's words still find every tile, and a connection is listed at either level.
    it(`leaves the Custom kinds to Advanced, unless a filter names one`, () => {
        const { state, catalog } = catalogAt(`all`);
        state.entries.value = [...state.entries.value, catalogEntry(`endpoint`)];
        expect(labels(catalog.groupedCatalog.value)).toEqual([`Observability`, `Your devices`, `Servers`, `Custom`]);

        state.advanced.value = false;
        expect(labels(catalog.groupedCatalog.value)).toEqual([`Observability`, `Your devices`, `Servers`]);
        expect(catalog.categoryScopes.value.map((scope) => scope.key)).toEqual([`observability`, `devices`, `servers`]);

        state.search.value = `endpoint`;
        expect(labels(catalog.groupedCatalog.value)).toEqual([`Custom`]);
    });

    it(`follows the list as connections arrive`, () => {
        const { state, catalog } = catalogAt(`connected`);
        expect(catalog.tiles.value.find((tile) => tile.entry.id === `ssh`)?.connected).toBe(0);

        state.capabilities.value = [...state.capabilities.value, connection(`ops`, `ssh`, { host: `ops.acme.dev` })];
        expect(catalog.tiles.value.find((tile) => tile.entry.id === `ssh`)?.connected).toBe(1);
    });

    it(`badges a tile with what its contribution bakes into the image`, () => {
        const { catalog } = catalogAt(``);

        expect(catalog.badgeEffects(contributionEntry(SENTRY))).toEqual([{ kind: `image` }]);
    });
});

describe(`the Connected slice`, () => {
    it(`lists the connections themselves, and the machines only syncing, under the same filter`, () => {
        const { state, catalog } = catalogAt(`connected`);
        expect(catalog.showingConnections.value).toBe(true);
        expect(catalog.connectionGroups.value.map((group) => [group.label, group.rows.map((row) => row.id)])).toEqual([
            [`Your devices`, [`device:rog`]],
            [`Servers`, [`office`]],
        ]);

        state.search.value = `rog`;
        expect(labels(catalog.connectionGroups.value)).toEqual([`Your devices`]);
        // Judged against the rows on screen, not the grid the slice replaced.
        state.search.value = `sentry`;
        expect([catalog.connectionGroups.value, catalog.nothingMatches.value]).toEqual([[], true]);
    });
});
