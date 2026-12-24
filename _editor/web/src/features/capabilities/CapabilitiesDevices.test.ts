// A machine reached by desktop sync alone is a real, live device that no capability tile accounts for. This page used
// to show no trace of it while the Devices board listed it as live — one machine, two screens, two answers. These
// mount the Linux PC tile with exactly that machine in the daemon's device list.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import * as actualUseDevices from "../../models/sandbox/devices/useDevices";
import { capabilitiesPage, contributing } from "../../testing/capabilitiesPage";

const NOW = 1_700_000_000_000;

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

// The confirmation dialog is a PrimeVue Dialog and reads the plugin's config while rendering.
const page = await capabilitiesPage({
    enabled: [contributing({ id: `linux`, kind: `device`, name: `Linux PC`, category: `devices` })],
    plugins: [(app) => app.use(PrimeVue)],
});

// One Linux machine, syncing and freshly reported, with no host capability behind it.
const syncOnly = (): Device => ({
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
});

const connectionsGroup = (el: HTMLElement): HTMLElement | undefined =>
    [...el.querySelectorAll<HTMLElement>(`*`)].find(
        (node) => node.textContent?.includes(`Your connections`) === true && node.querySelector(`button`) !== null,
    );

// Until 2026-12-23 it drew the tiles the app itself brings, with the counts they made, and swapped them for the real ones.
it(`lists and counts nothing before what is connected has been read, and all of it once it has`, async () => {
    fleet.value = [syncOnly()];
    const read = page.loaded.value;
    page.loaded.value = { state: `waiting`, since: Date.now(), retry: undefined };
    const el = page.open(`linux`);
    await nextTick();
    expect(connectionsGroup(el)?.textContent ?? ``).not.toContain(`radarsu-rog`);
    expect(el.querySelector(`nav`)).toBeNull();

    // One that could not be read keeps nobody waiting for the rest of the page, and still claims nothing of the tile.
    page.loaded.value = { state: `failed`, error: `no answer`, retry: undefined };
    await waitFor(() => expect(el.querySelector(`nav`)?.textContent).toContain(`Your devices`));
    expect(connectionsGroup(el)).toBeUndefined();

    page.loaded.value = read;
    await waitFor(() => expect(connectionsGroup(el)?.textContent).toContain(`radarsu-rog`));
});

// The row's other half. A machine listed under "your connections" holds no capability to remove, so without this the
// only way off this screen was the Devices board — which is where the reader is not.
it(`ends the machine's access from the tile that lists it, after naming what stops`, async () => {
    fleet.value = [syncOnly()];
    revoked.length = 0;
    const el = page.open(`linux`);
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
