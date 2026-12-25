// jsdom because the subject is what the card puts on screen. The card used to hold all of desktop sync; that
// moved to a row per device in the Devices list (SandboxDevices.test.ts). What is left is minting a pairing.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";

const canOperate = ref(true);
const pairToken = ref<string | undefined>(undefined);
const pairMode = ref<`sync` | `mirror` | undefined>(undefined);
const takeover = ref(false);
// Whether the daemon has said this sandbox can sync; undefined while the one read of it is in flight.
const available = ref<boolean | undefined>(true);
const enable = jest.fn(async () => {});
jest.doMock(`../../../../models/sandbox/devices/useDesktopSync`, () => ({
    useDesktopSync: () => ({
        canOperate,
        available,
        statusError: ref(undefined),
        folder: ref(`~/intentic/work`),
        defaultFolder: ref(`~/intentic/work`),
        pairToken,
        pairMode,
        minting: ref(false),
        mintFailure: ref(undefined),
        takeover,
        pairExpiresAt: ref(undefined),
        command: ref((os: string) => (os === `windows` ? `irm … | iex` : `curl … | sh`)),
        desktopLink: ref(undefined),
        enable,
        forget: () => {},
    }),
}));

// Whether a device already holds file sync, read off the devices list rather than a status call of its own:
// file sync is single-holder, so enrolling a second machine is a takeover the reader must be warned about by name.
const devices = ref<Device[]>([]);
// Enrolling a machine we can already reach: recorded rather than performed, since the subject is what the card
// sends — a device, a half, and a folder on THAT machine. The pairing and the command line are the daemon's.
const installCalls: { hostId: string; command: string; ask?: { mode?: string; localDir?: string } }[] = [];
// An answer the test holds back, for an install still running when the card closes.
let pending: Promise<{ ok: boolean; message: string }> | undefined;
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useDevices: () => ({ devices, error: ref(undefined), isLoading: ref(false), refetch: () => {} }),
    runDeviceCommand: (hostId: string, command: string, ask?: { mode?: string; localDir?: string }) => {
        installCalls.push({ hostId, command, ask });
        const answer = pending ?? Promise.resolve({ ok: true, message: `That device is enrolled.` });
        pending = undefined;
        return answer;
    },
}));
jest.doMock(`../../../../components/ScriptSourceSwitch.vue`, () => ({ default: defineComponent({ render: () => null }) }));

const { default: DesktopSyncCard } = await import("./DesktopSyncCard.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const holder = (label: string): Device => ({ key: label, label, sync: { machine: label, mode: `sync`, seenAt: Date.now() } });

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DesktopSyncCard) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(el);
    return el;
};

const shown = (): string => document.body.textContent ?? ``;
const clickButton = async (label: string): Promise<void> => {
    const button = [...document.body.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim().includes(label));
    button?.click();
    await nextTick();
};

afterEach(() => {
    canOperate.value = true;
    devices.value = [];
    installCalls.length = 0;
    pairToken.value = undefined;
    pairMode.value = undefined;
    takeover.value = false;
    available.value = true;
    enable.mockClear();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    forgetOperations();
});

// A member never sees the choice: the daemon caps their pairing at mirror anyway.
it(`offers a member the mirror flow alone`, () => {
    canOperate.value = false;
    mount();
    expect(shown()).toContain(`As a collaborator`);
    expect(shown()).not.toContain(`Enable desktop sync`);
});

// Takeover is offered only when a machine actually holds file sync, and names it, since taking over ends that
// device's sync.
it(`offers to take file sync over, naming the device that holds it`, async () => {
    devices.value = [holder(`radarsu-rog`)];
    mount();
    await clickButton(`Sync from a different device instead`);
    expect(shown()).toContain(`takes over from radarsu-rog`);
});

// A machine already connected as a device needs no one-liner: this sandbox can run the install out there itself.
it(`installs on a connected device instead of handing out its one-liner`, async () => {
    devices.value = [{ key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true }];
    mount();
    expect(shown()).toContain(`Set up on ada-laptop`);
    await clickButton(`Set up on ada-laptop`);
    // The folder is the mocked card's own value, and it is a path on THAT machine, not in the sandbox.
    expect(installCalls).toEqual([{ hostId: `ada-laptop`, command: `sync-install`, ask: { mode: `sync`, localDir: `~/intentic/work` } }]);
});

// Ports-only is the other half of the same button: no folder crosses, because mirroring touches no files.
it(`enrolls a connected device for ports only without sending a folder`, async () => {
    devices.value = [{ key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true }];
    mount();
    await clickButton(`Mirror ports only`);
    await clickButton(`Set up on ada-laptop`);
    expect(installCalls).toEqual([{ hostId: `ada-laptop`, command: `sync-install`, ask: { mode: `mirror` } }]);
});

// Each of these is a machine this sandbox cannot send a command to, or a flow the install command cannot carry.
it(`keeps to the one-liner for a device it cannot run on`, async () => {
    // Asleep, and enrolled-already, and a takeover (TAKEOVER=1 rides the one-liner alone).
    devices.value = [
        { key: `asleep`, label: `asleep-pc`, hostId: `asleep`, online: false },
        { key: `paired`, label: `paired-pc`, hostId: `paired`, online: true, sync: { machine: `paired`, mode: `mirror`, seenAt: Date.now() } },
    ];
    mount();
    expect(shown()).not.toContain(`Set up on asleep-pc`);
    expect(shown()).not.toContain(`Set up on paired-pc`);

    devices.value = [...devices.value, holder(`radarsu-rog`), { key: `ada`, label: `ada-laptop`, hostId: `ada`, online: true }];
    await nextTick();
    expect(shown()).toContain(`Set up on ada-laptop`);
    await clickButton(`Sync from a different device instead`);
    expect(shown()).not.toContain(`Set up on ada-laptop`);
    expect(installCalls).toEqual([]);
});

// Setting a device up takes minutes; closing Add device must not forget it. The run is the ledger's, so the card
// opened again holds every Set up button and then says what the device answered.
it(`keeps an install going and its answer across closing and reopening the card`, async () => {
    let answer: (value: { ok: boolean; message: string }) => void = () => {};
    const slow = new Promise<{ ok: boolean; message: string }>((resolve) => (answer = resolve));
    devices.value = [{ key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true }];
    pending = slow;
    mount();
    await clickButton(`Set up on ada-laptop`);
    app?.unmount();
    document.body.innerHTML = ``;
    mount();
    await nextTick();
    const button = [...document.body.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.includes(`Set up on ada-laptop`));
    expect(button?.disabled).toBe(true);
    answer({ ok: true, message: `That device is enrolled.` });
    await slow;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(shown()).toContain(`That device is enrolled.`);
    expect(installCalls).toHaveLength(1);
});
