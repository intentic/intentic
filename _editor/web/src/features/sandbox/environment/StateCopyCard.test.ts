// Pins what the card promises about the copy of the conversations and settings: that the switch alone turns it on, where a
// copy goes and when the last one was made, that a wait for the disk and a copy that did not finish are said, and that no
// switch is offered where there is no computer to copy to.
// jsdom: mounts the card and reads rendered DOM.
import "@intentic/testing/dom";
import type { DevicePairing, SyncStatus } from "@intentic/sandbox-contract/schemas/devices";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { formatClock } from "@intentic/ui/format";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";

const canShip = ref(true);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip }) }));
// The schema's own answer for a sandbox nobody has set anything on; undefined is a daemon older than the choice.
const stateCopy = ref<boolean | undefined>(false);
const defaults = SandboxSettingsSchema.parse({});
const patch = jest.fn<(fields: Partial<SandboxSettings>) => void>();
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings: computed(() => ({ ...defaults, stateCopy: stateCopy.value })), patch, refusal: ref(undefined) }),
}));
const status = ref<SyncStatus | undefined>();
jest.doMock(`../../../models/sandbox/devices/useSyncStatus`, () => ({ useSyncStatus: () => ({ status }) }));

const { default: StateCopyCard } = await import("./StateCopyCard.vue");

const MINUTE = 60_000;
const syncing = (pairing: Partial<DevicePairing>, said: Partial<SyncStatus> = {}): SyncStatus => ({
    enrolled: true,
    syncing: true,
    available: true,
    machines: [
        {
            hostname: `ada-pc`,
            os: `linux`,
            pairings: [{ sandboxId: `sbx-1`, mode: `sync`, localDir: `/home/ada/acme-shop`, ...pairing }],
            ports: [],
            agent: { running: true },
            capturedAt: Date.now(),
        },
    ],
    stateCopy: {},
    ...said,
});

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(StateCopyCard) });
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.mount(el);
    await nextTick();
    return el;
};
const toggle = (el: HTMLElement): HTMLInputElement | null => el.querySelector<HTMLInputElement>(`input[type="checkbox"]`);

beforeEach(() => {
    // The way to Devices is an address inside the sandbox that is open.
    activeSandboxId.value = `sbx-1`;
    canShip.value = true;
    stateCopy.value = false;
    status.value = syncing({ stateCopy: { wanted: false } });
    patch.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

test("off as a sandbox starts, it says where a copy would go, and the switch is what turns it on", async () => {
    const el = await mount();
    expect(toggle(el)?.checked).toBe(false);
    expect(el.textContent).toContain(`To ada-pc · /home/ada/acme-shop/.intentic`);
    expect(el.textContent).not.toContain(`copied yet`);
    toggle(el)?.click();
    expect(patch).toHaveBeenCalledWith({ stateCopy: true });
});

test("on, each computer says when it last made one", async () => {
    stateCopy.value = true;
    status.value = syncing({ stateCopy: { wanted: true } });
    const el = await mount();
    expect(el.textContent).toContain(`Not copied yet`);
    status.value = syncing({ stateCopy: { wanted: true, copying: true } });
    await nextTick();
    expect(el.textContent).toContain(`Copying now`);
    status.value = syncing({ stateCopy: { wanted: true, run: 1, at: Date.now() - 4.5 * MINUTE } });
    await nextTick();
    expect(el.textContent).toContain(`Copied 4m ago`);
    // It follows deletions, so it is no safety net, and says so.
    expect(el.textContent).toContain(`deleted from the copy too`);
    toggle(el)?.click();
    expect(patch).toHaveBeenCalledWith({ stateCopy: false });
});

test("a copy held back by a busy disk says it waits, and one that did not finish says why", async () => {
    stateCopy.value = true;
    const since = Date.now() - 31 * MINUTE;
    status.value = syncing({ stateCopy: { wanted: true, run: 1, at: Date.now() - 41 * MINUTE } }, { stateCopy: { waitingSince: since } });
    const el = await mount();
    expect(el.textContent).toContain(`waiting since ${formatClock(since)}`);
    expect(el.textContent).toContain(`disk to be quieter`);
    status.value = syncing({ stateCopy: { wanted: true, failure: `no space left on device` } });
    await nextTick();
    expect(el.textContent).not.toContain(`waiting since`);
    expect(el.textContent).toContain(`did not finish: no space left on device`);
});

test("with no computer holding /work it says so and offers no switch, but one left on can be turned off", async () => {
    // A project's own folder never gets a copy, and a computer that only carries ports has no folder at all.
    for (const machines of [[], syncing({ remoteDir: `/work/my-app` }).machines, syncing({ mode: `mirror`, localDir: undefined }).machines]) {
        status.value = { ...syncing({}), machines };
        const el = await mount();
        expect(el.textContent).toContain(`No computer syncs this sandbox's files`);
        expect(toggle(el)).toBeNull();
        expect(el.querySelector(`a`)?.getAttribute(`href`)).toContain(`devices`);
        app?.unmount();
    }
    stateCopy.value = true;
    expect(toggle(await mount())?.checked).toBe(true);
});

test("a computer whose agent is from before the choice is said to copy whatever the switch says", async () => {
    status.value = syncing({ backupStatus: `watching` });
    const el = await mount();
    expect(toggle(el)?.checked).toBe(false);
    expect(el.textContent).toContain(`copies by itself, on or off, until it is updated`);
    expect(el.textContent?.split(`/home/ada/acme-shop/.intentic`)).toHaveLength(2);
});

// What a folder on somebody's computer is called is a maintainer's to read, as the two cards under this one are.
test("a member below maintainer is told whose it is, and an older daemon draws nothing", async () => {
    canShip.value = false;
    const el = await mount();
    expect(toggle(el)).toBeNull();
    expect(el.textContent).not.toContain(`/home/ada`);
    app?.unmount();
    canShip.value = true;
    stateCopy.value = undefined;
    expect((await mount()).textContent).toBe(``);
});
