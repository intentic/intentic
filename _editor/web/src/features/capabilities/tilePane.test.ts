// Pins what the open tile lists beside its form: the background processes serving its connections (by the extension
// behind each), the synced machines on it, its rows' live state and facts, the singleton's rebuild link, and the
// registry counts and recommendation it shows.
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { RegistryEntry } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { CapabilityRecommendation, CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { effectScope, type EffectScope, ref } from "vue";
import type { BackgroundProcessRow } from "../../models/terminal/useBackgroundProcesses";
import type { ConnectionSources } from "./model/connectionRows";
import type { DeviceConnection } from "./model/deviceConnections";
import { useTilePane } from "./tilePane";

const instance = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>, status: CapabilityStatus = { state: `active` }) =>
    ({ id, kind, status, config, secrets: [] }) satisfies CapabilitySummary;
// Two extensions contributing relay connectors: the gateway serving a connection is its own extension's.
const extension = (id: string, connectors: readonly string[]): ExtensionSummary =>
    ({
        id,
        enabled: true,
        manifest: { contributes: { capabilities: connectors.map((connector) => ({ id: connector, kind: `cli` })) } },
    }) as unknown as ExtensionSummary;
const ENABLED = [extension(`intentic.chat`, [`discord`, `slack`]), extension(`intentic.mail`, [`imap`])];
const process = (extensionId: string | undefined, name: string, running = true): BackgroundProcessRow => ({
    id: `${extensionId ?? `session`}/${name}`,
    name,
    ...(extensionId === undefined ? {} : { extensionId, processName: name }),
    running,
});

const LINUX: CapabilityCatalogEntry = {
    id: `linux`,
    name: `Linux PC`,
    kind: `device`,
    category: `devices`,
    description: `Your Linux PC.`,
    fields: [{ key: `platform`, label: ``, value: `linux` }],
};
const WALLET: CapabilityCatalogEntry = {
    id: `wallet`,
    name: `Wallet`,
    kind: `wallet`,
    category: `business`,
    description: `Pay.`,
    fields: [],
    singleton: true,
};
const synced = (entryId: string, machine: string): DeviceConnection => ({
    id: `device:${machine}`,
    entryId,
    title: machine,
    mark: { icon: `linux` },
    detail: `Linux`,
    state: `live`,
    tone: `success`,
    rank: 3,
    note: `no command access`,
    machine,
});
const host = (id: string, online: boolean): HostSummary => ({
    id,
    platform: `linux`,
    environments: [{ key: `native`, online }],
    online,
    facts: { os: `Ubuntu 24.04`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [] },
});
const published = (trust: string): RegistryEntry => ({ trust }) as unknown as RegistryEntry;

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

const paneOn = (selected: CapabilityCatalogEntry | undefined) => {
    const hosts = [host(`box`, true)];
    const state = {
        selected: ref(selected),
        instances: ref([instance(`box`, `device`, { platform: `linux` })]),
        sources: ref<ConnectionSources>({
            host: (id) => hosts.find((found) => found.id === id),
            browser: () => undefined,
            phone: () => undefined,
            vpn: [],
            netdisk: [],
            devices: [],
        }),
        syncOnly: ref([synced(`linux`, `rog`), synced(`windows`, `omen`)]),
        processRows: ref<BackgroundProcessRow[]>([]),
        enabled: ref(ENABLED),
        published: ref([published(`verified`), published(`community`), published(`verified`)]),
        recommendationFor: (tile: string): CapabilityRecommendation | undefined =>
            tile === `linux` ? { entry: `linux`, evidence: `deploy/hosts`, reason: `you deploy to a Linux box`, prefill: {} } : undefined,
    };
    const scope = effectScope();
    scopes.push(scope);
    return { state, pane: scope.run(() => useTilePane(state))! };
};

describe(`the open tile`, () => {
    it(`links a singleton's pending rebuild, and nothing that a row can finish itself`, () => {
        const { pane } = paneOn(WALLET);

        expect(pane.soleRebuildStep(instance(`wallet`, `wallet`, {}, { state: `pending`, detail: `rebuild the sandbox` }))).toBe(true);
        expect(pane.soleRebuildStep(instance(`wallet`, `wallet`, {}))).toBe(false);
        expect(paneOn(LINUX).pane.soleRebuildStep(instance(`box`, `device`, {}, { state: `pending` }))).toBe(false);
    });

    it(`follows the processes as they start`, () => {
        const { state, pane } = paneOn(LINUX);
        state.instances.value = [instance(`team`, `cli`, { provider: `discord` })];
        expect(pane.cardProcesses.value).toEqual([]);

        const gateway = process(`intentic.chat`, `gateway`);
        state.processRows.value = [gateway];
        expect(pane.cardProcesses.value).toEqual([gateway]);
    });
});
