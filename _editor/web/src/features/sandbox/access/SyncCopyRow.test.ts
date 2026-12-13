// Folder sync offered beside publishing, as the other way to keep a copy of /work: absent where the daemon cannot do it,
// "Set up" with the disk it costs while nothing syncs, and each folder by computer once something does.
import "@intentic/testing/dom";
import type { DevicePairing, DeviceReport, SyncStatus } from "@intentic/sandbox-contract/schemas/devices";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { IconStub } from "@intentic/ui/testing";

import SyncCopyRow from "./SyncCopyRow.vue";

const mount = async (status?: SyncStatus): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] });
    const app = createApp({ render: () => h(SyncCopyRow, { status }) });
    app.component(`Icon`, IconStub);
    app.use(PrimeVue).use(router);
    app.mount(el);
    await router.isReady();
    await nextTick();
    return el;
};

const machine = (localDir?: string): DeviceReport => {
    const pairing: DevicePairing = { sandboxId: `s1`, mode: `sync` };
    if (localDir !== undefined) {
        pairing.localDir = localDir;
    }
    return { hostname: `rog`, os: `windows`, pairings: [pairing], ports: [], agent: { running: true, installed: `0.1.0` }, capturedAt: Date.now() };
};

afterEach(() => {
    document.body.innerHTML = ``;
});

it(`draws nothing where the daemon does not offer sync, or cannot say`, async () => {
    expect((await mount()).textContent?.trim()).toBe(``);
    expect((await mount({ enrolled: false, available: false })).textContent?.trim()).toBe(``);
});

it(`offers setting it up, with what it costs, while no folder holds the files`, async () => {
    const text = (await mount({ enrolled: true, available: true, syncing: false, machines: [machine()] })).textContent ?? ``;
    expect(text).toContain(`Not synced to a computer`);
    expect(text).toContain(`as much disk as the workspace`);
    expect(text).toContain(`Set up sync`);
});

it(`names each computer's folder once one holds the files`, async () => {
    const text = (await mount({ enrolled: true, available: true, syncing: true, machines: [machine(`C:\\Users\\ada\\intentic\\web`)] })).textContent ?? ``;
    expect(text).toContain(`Synced to your computer`);
    expect(text).toContain(`rog`);
    expect(text).toContain(`C:\\Users\\ada\\intentic\\web`);
    expect(text).toContain(`Manage`);
});
