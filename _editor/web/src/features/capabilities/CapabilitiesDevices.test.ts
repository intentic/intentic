// A machine reached by desktop sync alone is a real, live device that no capability tile accounts for. This page used
// to show no trace of it while the Devices board listed it as live — one machine, two screens, two answers. These
// mount the Linux PC tile with exactly that machine in the daemon's device list.
import "@intentic/testing/dom";
import type { Loaded } from "@intentic/extension-api";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import * as actualVueRouter from "vue-router";
import { linkOf } from "../../lib/routes/links";

// The page as the shell routes it: inside a sandbox, so each move the page makes lands on an address inside it.
const BOX = `a1b2c3d4e5f6`;
const CAPABILITIES_ROUTE = { frame: `inside`, page: `capabilities` } as const;
import * as actualUseDevices from "../../models/sandbox/devices/useDevices";

const NOW = 1_700_000_000_000;

const push = jest.fn();
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRoute: () => ({ meta: CAPABILITIES_ROUTE, params: { sandbox: BOX, entry: `linux` }, query: {} }) as never,
    useRouter: () => ({ push, replace: jest.fn() }) as never,
}));

const READ: Loaded<unknown> = { state: `ready`, data: {}, refreshing: false, refreshError: undefined };
const capabilitiesRead = ref<Loaded<unknown>>(READ);

// No capabilities at all: the tile exists, and nothing is connected on it. The machine below is the only row it can
// possibly draw, so anything on screen came from the device list.
jest.doMock(`../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({
        recommendationFor: () => undefined,
        capabilities: ref([]),
        loaded: capabilitiesRead,
        error: ref(undefined),
        add: jest.fn(),
        remove: { mutateAsync: jest.fn(), isPending: ref(false) },
        rename: { mutateAsync: jest.fn(), isPending: ref(false) },
        refetch: jest.fn(),
        dismissRecommendation: { mutateAsync: jest.fn(), isPending: ref(false) },
    }),
    browseMarketplace: jest.fn(),
    // The connect forms read these at link time though no case here opens one; a mock missing a name anything in
    // the graph imports is refused.
    readRemoteRefs: jest.fn(async () => ({ refs: [] })),
    probeCapability: jest.fn(),
}));

// The Linux PC tile is contributed by the devices extension, not the static catalog, so the tile under test only
// exists while this is enabled.
const devicesExtension = {
    id: `intentic.devices`,
    manifest: {
        contributes: {
            capabilities: [
                {
                    id: `linux`,
                    kind: `device`,
                    catalog: { name: `Linux PC`, logo: `linux`, description: `Your Linux PC, shell, files, desktop.`, category: `devices` },
                    fields: [],
                },
            ],
        },
    },
};
jest.doMock(`../../models/extensions/useExtensions`, () => ({
    useExtensions: () => ({
        contributionOf: () => undefined,
        enabled: ref([devicesExtension]),
        extensions: ref([devicesExtension]),
        loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }),
    }),
}));
jest.doMock(`../extensions/useRegistry`, () => ({ useRegistry: () => ({ entries: ref([]) }) }));
jest.doMock(`../../models/terminal/useBackgroundProcesses`, () => ({
    useBackgroundProcesses: () => ({ rows: ref([]), busy: ref(undefined), start: jest.fn(), stop: jest.fn() }),
    viewProcessLogs: jest.fn(),
}));
jest.doMock(`../../models/sandbox/devices/useLiveLinks`, () => ({
    importForticlient: jest.fn(),
    useLiveLinks: () => ({ links: ref([]), error: ref(undefined), open: jest.fn(), close: jest.fn() }),
}));
jest.doMock(`./connect/BrowserProfileDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`./connect/hosts/HostConnectDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));

// The daemon's device registry, the list both screens now read. Only `useDevices` and the revoke are replaced;
// everything else in that module keeps working for whatever else the page mounts.
const fleet = ref<Device[]>([]);
// Which machine the tile asked the daemon to cut off; no device connection needed, unlike everything else here.
const revoked: string[] = [];
jest.doMock(`../../models/sandbox/devices/useDevices`, () => ({
    ...actualUseDevices,
    useDevices: () => ({
        devices: computed(() => fleet.value),
        readAt: computed(() => NOW),
        loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }),
        error: computed(() => undefined),
        isLoading: ref(false),
        refetch: jest.fn(),
    }),
    revokeSyncDevice: async (machine: string) => void revoked.push(machine),
}));

const { default: Capabilities } = await import("./Capabilities.vue");

// One Linux machine, syncing and freshly reported, with no host capability behind it.
const syncOnly = (overrides: Partial<Device> = {}): Device => ({
    key: `radarsu-rog`,
    label: `radarsu-rog`,
    sync: { machine: `radarsu-rog`, mode: `sync`, seenAt: NOW },
    platform: `linux`,
    report: {
        hostname: `radarsu-rog`,
        os: `linux`,
        pairings: [],
        ports: [],
        agent: { running: true, installed: `1.252.0` },
        capturedAt: NOW,
    },
    ...overrides,
});

const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(Capabilities) });
    // The confirmation dialog is a PrimeVue Dialog and reads the plugin's config while rendering.
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.component(
        `RouterLink`,
        defineComponent({
            setup:
                (_, { slots }) =>
                () =>
                    h(`a`, slots["default"]?.()),
        }),
    );
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

const connectionsGroup = (el: HTMLElement): HTMLElement | undefined =>
    [...el.querySelectorAll<HTMLElement>(`*`)].find(
        (node) => node.textContent?.includes(`Your connections`) === true && node.querySelector(`button`) !== null,
    );

it(`lists a machine that only syncs, on the tile that would give it commands`, async () => {
    fleet.value = [syncOnly()];
    const el = mount();
    await nextTick();

    const group = connectionsGroup(el);
    expect(group?.textContent).toContain(`radarsu-rog`);
    // The same word the Devices board gives it: the two screens are reading one list now.
    expect(group?.textContent).toContain(`Live`);
    // And what it still cannot do, which is the reason it is on this tile rather than absent from it.
    expect(group?.textContent).toContain(`no command access`);
});

// Until 2026-12-23 it drew the tiles the app itself brings, with the counts they made, and swapped them for the real ones.
it(`lists and counts nothing before what is connected has been read, and all of it once it has`, async () => {
    fleet.value = [syncOnly()];
    capabilitiesRead.value = { state: `waiting`, since: Date.now(), retry: undefined };
    const el = mount();
    await nextTick();
    expect(connectionsGroup(el)?.textContent ?? ``).not.toContain(`radarsu-rog`);
    expect(el.querySelector(`nav`)).toBeNull();

    // One that could not be read keeps nobody waiting for the rest of the page, and still claims nothing of the tile.
    capabilitiesRead.value = { state: `failed`, error: `no answer`, retry: undefined };
    await waitFor(() => expect(el.querySelector(`nav`)?.textContent).toContain(`Your devices`));
    expect(connectionsGroup(el)).toBeUndefined();

    capabilitiesRead.value = READ;
    await waitFor(() => expect(connectionsGroup(el)?.textContent).toContain(`radarsu-rog`));
});

it(`carries the machine's own name into the form that connects it`, async () => {
    fleet.value = [syncOnly()];
    push.mockClear();
    const el = mount();
    await nextTick();

    // Last, not first: the form over it, for a machine not listed here, ends in the same word.
    const connect = [...(connectionsGroup(el)?.querySelectorAll(`button`) ?? [])].findLast((button) => button.textContent?.includes(`Connect`));
    connect?.click();
    await nextTick();

    // Named after the enrollment on purpose: both doors answering to one name is what folds them into a single row.
    expect(linkOf(push.mock.calls.at(-1)?.[0])).toMatchObject({ page: `capabilities`, params: { entry: `linux` }, query: { device: `radarsu-rog` } });
});

// The row's other half. A machine listed under "your connections" holds no capability to remove, so without this the
// only way off this screen was the Devices board — which is where the reader is not.
it(`ends the machine's access from the tile that lists it, after naming what stops`, async () => {
    fleet.value = [syncOnly()];
    revoked.length = 0;
    const el = mount();
    await nextTick();

    const disconnect = [...(connectionsGroup(el)?.querySelectorAll(`button`) ?? [])].find((button) => button.textContent?.includes(`Disconnect`));
    disconnect?.click();
    await nextTick();

    // The confirm is the whole point of the second click: revoking stops file sync and port mirroring.
    expect(document.body.textContent).toContain(`Disconnect radarsu-rog?`);
    expect(revoked).toEqual([]);

    // Last, not first: the row's own button carries the same word, and the dialog's is the one that acts.
    const confirm = [...document.body.querySelectorAll(`button`)].findLast((button) => button.textContent?.trim() === `Disconnect`);
    confirm?.click();
    await nextTick();

    expect(revoked).toEqual([`radarsu-rog`]);
});

it(`says nothing about a machine already connected as a device`, async () => {
    fleet.value = [syncOnly({ hostId: `radarsu-rog`, online: true })];
    const el = mount();
    await nextTick();

    // It is a capability instance now, and this tile draws it the ordinary way — never twice. Asserted over the whole
    // tile, whose one group, with no instance mocked in, holds only the new connection's row.
    expect(el.textContent).not.toContain(`no command access`);
    expect(connectionsGroup(el)?.textContent).not.toContain(`radarsu-rog`);
});
