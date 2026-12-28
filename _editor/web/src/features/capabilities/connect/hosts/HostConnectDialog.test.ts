// The command here is read and pasted onto a second machine, so a local dev build must not render it by repo path
// (the checkout isn't on that machine). Pins that flipping the script-source switch actually rewrites the copied
// line.
import "@intentic/testing/dom";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import PrimeVue from "primevue/config";
import { waitFor } from "@intentic/testing/bun";
import { type App, computed, h, ref } from "vue";
import { installI18n } from "@intentic/ui/i18n";
import { mounting } from "../../../../testing/mounting";
import { namedSandboxRpc } from "../../../../testing/sandboxRpcFake";

// The composable reads only the sandbox's address and a minted pairing token (and, for the roster read, that the sandbox is
// answering); everything else in the command is built here.
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ daemonUrl: ref(`https://sandbox-abc.intentic.dev`), reachable: ref(true) }) }));
const KEPT = { sandbox: `https://sandbox-abc.intentic.dev`, key: `isk_standing` };
const rpc = jest.fn(async (procedure: string, _input?: unknown) =>
    procedure === `peers.pairHost` ? { token: `pair-token`, expiresIn: 600 } : procedure === `peers.keepHost` ? KEPT : { hosts: [] },
);
const saved: { blob: Blob; name: string }[] = [];
jest.doMock(`../../../../lib/files/saveBlob`, () => ({ saveBlob: (blob: Blob, name: string) => void saved.push({ blob, name }) }));
// allow(editor-module-mock): the dialog pairs and reads its roster through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));
jest.doMock(`../../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ rename: { mutateAsync: jest.fn() } }) }));
// The fleet the dialog reads Windows PCs' distros off; empty unless a test connects one.
const fleet = ref<Device[]>([]);
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useDevices: () => ({ devices: computed(() => fleet.value), readAt: ref(0), error: ref(undefined), isLoading: ref(false), refetch: () => {} }),
}));

// The desktop app, as the page sees it: whether this build pairs a device itself, and the links handed to it.
const appPairs = ref(false);
const opened: string[] = [];
jest.doMock(`../../../../app/environments/desktop`, () => ({
    desktopApp: () => ({ devicePair: appPairs.value }),
    openDesktopLink: (link: string) => opened.push(link),
}));

const { default: HostConnectDialog } = await import("./HostConnectDialog.vue");
const { scriptSource } = await import("../../../../app/environments/scriptCommand");

// Dialog content isn't under the mount point (PrimeVue teleports to body). `visible` starts false and flips, since
// minting hangs off that transition, as on the tile.
const mountHere = mounting();
// PrimeVue's config renders the header, and the lead sentence is an <i18n-t>, which needs the i18n plugin.
const host = { plugins: [(app: App) => app.use(PrimeVue), installI18n] };
const PANEL = { platform: `linux`, grants: [{ key: `shell`, icon: `terminal` as const, word: `Run commands`, on: true }] };
const open = (id = `my-desktop`): void => {
    const visible = ref(false);
    mountHere({ render: () => h(HostConnectDialog, { ...PANEL, visible: visible.value, id }) }, {}, host);
    visible.value = true;
};

const pill = (label: string): HTMLButtonElement =>
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!;

it(`rewrites the command between the working-tree script and the released one`, async () => {
    scriptSource.value = `checkout`;
    open();

    // The token is minted on open, so the command only exists after that round trip.
    await waitFor(() => expect(document.body.textContent).toContain(`PAIR_TOKEN='pair-token'`));
    expect(document.body.textContent).toContain(`sh _site/site/public/scripts/device.sh`);

    pill(`Standard`).click();

    // Same env, fetched delivery: the form for a machine that's never seen the repo. Waited for, not ticked, since
    // Shiki highlights in a promise and Code.vue holds the previous markup mid-flight, so the new command lands a
    // microtask later than the click.
    await waitFor(() => expect(document.body.textContent).toContain(`curl -fsSL https://intentic.dev/device |`));
    expect(document.body.textContent).toContain(`PAIR_TOKEN='pair-token'`);
    expect(document.body.textContent).not.toContain(`_site/site/public/scripts/device.sh`);
});

// A distro of a Windows PC already connected is connected from that PC, where the reader has PowerShell open and
// not the distro's terminal: the same one-liner, handed to the distro through wsl.exe as one argument.
it(`hands a WSL distro's command to PowerShell when the device is named for one`, async () => {
    scriptSource.value = `published`;
    fleet.value = [
        {
            key: `rog`,
            label: `rog`,
            hostId: `rog`,
            online: true,
            facts: {
                os: `Windows`,
                arch: `x64`,
                shell: `PowerShell 7`,
                home: `C:\\Users\\radar`,
                roots: [],
                hostname: `rog`,
                wslDistros: [`Arch`, `Ubuntu`, `docker-desktop`],
            },
        },
    ];
    open(`rog-wsl-arch`);

    await waitFor(() => expect(document.body.textContent).toContain(`PAIR_TOKEN='pair-token'`));
    expect(document.body.textContent).toContain(`wsl -d Arch --exec sh -c "curl -fsSL https://intentic.dev/device |`);
    expect(document.body.textContent).toContain(`Open PowerShell`);
    expect(document.body.textContent).not.toContain(`docker-desktop`);

    // The other way in stays one click away, for a reader already inside the distro.
    pill(`Linux terminal`).click();
    await waitFor(() => expect(document.body.textContent).not.toContain(`wsl -d Arch`));
    expect(document.body.textContent).toContain(`Open a terminal`);
    fleet.value = [];
});

// Inside the desktop app on a computer of the device's own kind, the app runs the pairing itself: one press, the command
// kept for another machine. The test browser reads as Linux, so a Linux device is "this computer's kind".
describe(`in the desktop app`, () => {
    afterEach(() => {
        appPairs.value = false;
        opened.length = 0;
    });

    it(`connects this computer with one press, handing the app the sandbox and the pairing it minted`, async () => {
        appPairs.value = true;
        open(`my-desktop`);
        await waitFor(() => expect(pill(`Connect this computer`)).toBeInstanceOf(HTMLButtonElement));
        expect(document.body.textContent, `the command for another machine went away`).toContain(`PAIR_TOKEN='pair-token'`);
        pill(`Connect this computer`).click();
        expect(opened).toEqual([`intentic://device-pair?url=https%3A%2F%2Fsandbox-abc.intentic.dev&pair=pair-token`]);
        await waitFor(() => expect(document.body.textContent).toContain(`Connecting this computer`));
    });
});

// A computer installed anew forgets its connection, so the stick it is installed from carries one that lasts.
describe(`the stick an Intentic OS computer is installed from`, () => {
    beforeEach(() => {
        saved.length = 0;
        rpc.mockClear();
    });
    const kept = () => rpc.mock.calls.filter(([procedure]) => procedure === `peers.keepHost`).map(([, input]) => input);
    const openStick = async (): Promise<void> => {
        open(`jurek`);
        const row = () => [...document.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)].find((button) => button.textContent.includes(`install stick`));
        await waitFor(() => expect(row()).toBeInstanceOf(HTMLButtonElement));
        row()!.click();
        await waitFor(() => expect(pill(`Save key file`)).toBeInstanceOf(HTMLButtonElement));
    };
    const tick = (label: string): void =>
        [...document.querySelectorAll(`label`)].find((candidate) => candidate.textContent.includes(label))!.querySelector(`input`)!.click();
    const type = async (placeholder: string, text: string): Promise<void> => {
        await waitFor(() => expect(document.querySelector(`input[placeholder^="${placeholder}"]`)).not.toBeNull());
        const field = document.querySelector<HTMLInputElement>(`input[placeholder^="${placeholder}"]`)!;
        field.value = text;
        field.dispatchEvent(new Event(`input`));
    };

    it(`is given a key file, and only when asked`, async () => {
        await openStick();
        expect(kept()).toEqual([]);
        pill(`Save key file`).click();
        await waitFor(() => expect(document.body.textContent).toContain(`Copy it onto the stick`));
        expect(kept()).toEqual([{ query: { id: `jurek` } }]);
        expect(saved.map(({ name }) => name)).toEqual([`intentic-enroll.json`]);
        expect(JSON.parse(await saved[0]!.blob.text())).toEqual(KEPT);
    });

    it(`serves several PCs, asks nobody and joins the Wi-Fi when told to, whose password goes into the file alone`, async () => {
        await openStick();
        tick(`For several PCs`);
        tick(`Install without asking`);
        await type(`Wi-Fi name`, `Office`);
        await type(`Wi-Fi password`, `correct horse`);
        pill(`Save key file`).click();
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(kept()).toEqual([{ query: { id: `jurek`, several: `true` } }]);
        expect(JSON.parse(await saved[0]!.blob.text())).toEqual({ ...KEPT, unattended: true, wifi: { ssid: `Office`, password: `correct horse` } });
    });
});

it(`offers a Windows computer no key file`, async () => {
    mountHere(HostConnectDialog, { ...PANEL, platform: `windows`, visible: true, inline: true, id: `rog` }, host);
    await waitFor(() => expect(document.body.textContent).toContain(`pair-token`));
    expect(document.body.textContent).not.toContain(`Intentic OS install stick`);
});

// Under its machine's row, the panel exists only while the pairing does: it mints as it appears and forgets as it goes,
// and opened again under the name it just gave the machine it mints nothing, since the machine reconnects by itself.
describe(`under the machine's own row`, () => {
    const pairs = (): number => rpc.mock.calls.filter(([procedure]) => procedure === `peers.pairHost`).length;

    it(`follows the machine to its new name without minting again`, async () => {
        const before = pairs();
        mountHere(HostConnectDialog, { ...PANEL, visible: true, inline: true, id: `rog`, renamed: true }, host);

        await waitFor(() => expect(document.body.textContent).toContain(`Named rog`));
        expect(pairs()).toBe(before);
    });
});
