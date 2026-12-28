// What the dialog sends: which computer, files or ports, a folder on THAT computer. The pairing and the command line are
// the daemon's.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { type App, computed, defineComponent, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const canOperate = ref(true);
const pairToken = ref<string | undefined>(undefined);
const takeover = ref(false);
const folder = ref(`~/intentic/work`);
const enable = jest.fn(async (_mode: string) => void (pairToken.value = `pair_abc`));
jest.doMock(`../../../../models/sandbox/devices/useDesktopSync`, () => ({
    useDesktopSync: () => ({
        canOperate,
        available: ref(true),
        statusError: ref(undefined),
        folder,
        defaultFolder: ref(`~/intentic/work`),
        pairToken,
        pairMode: ref(undefined),
        minting: ref(false),
        mintFailure: ref(undefined),
        takeover,
        pairExpiresAt: ref(undefined),
        command: computed(() => (pairToken.value === undefined ? undefined : (os: string) => (os === `windows` ? `irm … | iex` : `curl … | sh`))),
        desktopLink: ref(undefined),
        enable,
        forget: () => {},
    }),
}));
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: ref({ name: `work` }), daemonUrl: ref(`https://sandbox-abc.intentic.dev`) }),
}));
const devices = ref<Device[]>([]);
const sent: { hostId: string; command: string; ask?: unknown }[] = [];
// An answer the test holds back, for an install still running when the dialog closes.
let pending: Promise<{ ok: boolean; message: string }> | undefined;
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useDevices: () => ({ devices, refetch: () => {} }),
    runDeviceCommand: (hostId: string, command: string, ask?: unknown) => {
        sent.push({ hostId, command, ask });
        const answer = pending ?? Promise.resolve({ ok: true, message: `Synced: work` });
        pending = undefined;
        return answer;
    },
}));
jest.doMock(`../../../../components/ScriptSourceSwitch.vue`, () => ({ default: defineComponent({ render: () => null }) }));

const { default: SyncFolderDialog } = await import("./SyncFolderDialog.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const mount = mounting();
const open = async (on?: string): Promise<void> => {
    mount(SyncFolderDialog, { open: true, on }, { plugins: [(app: App) => app.use(PrimeVue), installI18n] });
    await nextTick();
};
const shown = (): string => document.body.textContent ?? ``;
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === label);
const press = async (label: string): Promise<void> => {
    expect(button(label), `no "${label}" in: ${shown()}`).toBeInstanceOf(HTMLButtonElement);
    button(label)?.click();
    await nextTick();
};

const laptop: Device = {
    key: `ada-laptop`,
    label: `ada-laptop`,
    hostId: `ada-laptop`,
    online: true,
    facts: { os: `Windows 11`, arch: `x64`, shell: `PowerShell`, home: `C:\\Users\\ada`, roots: [] },
};
const holder: Device = { key: `rog`, label: `rog`, hostId: `rog`, online: true, sync: { machine: `rog`, mode: `sync`, seenAt: Date.now() } };

beforeEach(() => {
    canOperate.value = true;
    devices.value = [];
    pairToken.value = undefined;
    takeover.value = false;
    folder.value = `~/intentic/work`;
    pending = undefined;
    sent.length = 0;
    enable.mockClear();
    forgetOperations();
});

it(`sets a connected computer up from here, in that computer's own paths`, async () => {
    devices.value = [laptop];
    await open();
    await press(`Start syncing`);
    expect(sent).toEqual([
        { hostId: `ada-laptop`, command: `sync-install`, ask: { mode: `sync`, localDir: expect.stringMatching(/^C:\\Users\\ada\\/u) } },
    ]);
    expect(enable).not.toHaveBeenCalled();
});

it(`sends no folder for the ports alone`, async () => {
    devices.value = [laptop];
    await open();
    await press(`Ports only`);
    await press(`Mirror ports`);
    expect(sent).toEqual([{ hostId: `ada-laptop`, command: `sync-install`, ask: { mode: `mirror` } }]);
});

// Files are one computer's at a time, so starting here is what stops it there: said by name before the press.
it(`names the computer that stops, and moves the files from it`, async () => {
    devices.value = [holder, laptop];
    await open();
    expect(shown()).toContain(`rog stops syncing`);
    await press(`Start syncing`);
    expect(sent.map(({ ask }) => ask)).toEqual([expect.objectContaining({ takeover: true })]);
});

it(`hands out a command where no computer here can be told`, async () => {
    devices.value = [{ ...laptop, online: false }, holder];
    await open();
    expect(button(`Start syncing`)).toBeUndefined();
    await press(`Get the command`);
    expect(enable).toHaveBeenCalledWith(`sync`);
    await waitFor(() => expect(shown()).toMatch(/curl|irm/u));
});

// The daemon caps a collaborator's pairing at the ports, on a computer of their own.
it(`offers a collaborator the ports, and none of the owner's computers`, async () => {
    canOperate.value = false;
    devices.value = [laptop];
    await open();
    expect(shown()).toContain(`Ports on my computer`);
    expect(shown()).not.toContain(`ada-laptop`);
    await press(`Get the command`);
    expect(enable).toHaveBeenCalledWith(`mirror`);
});

it(`keeps a setup going, and what the computer answered, across closing and opening again`, async () => {
    let answer: (value: { ok: boolean; message: string }) => void = () => {};
    pending = new Promise((resolve) => (answer = resolve));
    devices.value = [laptop];
    await open();
    await press(`Start syncing`);
    mount.unmount();
    await open();
    expect(button(`Start syncing`)?.disabled).toBe(true);
    answer({ ok: true, message: `Synced: work` });
    await waitFor(() => expect(shown()).toContain(`Synced: work`));
    expect(sent).toHaveLength(1);
});
