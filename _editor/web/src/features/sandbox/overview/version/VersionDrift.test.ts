// Which side the version card's drift rows blame, and what they offer for it.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { RAW_ROUTE_NAMES, rawRouteFingerprints, SANDBOX_ROUTE_NAMES, sandboxRouteFingerprints, sandboxRoutePrints } from "@intentic/sandbox-contract";
import { type App, createApp, h, nextTick, ref } from "vue";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { resetContractFreshness } from "../../../../client/sandbox/contractFreshness";
import { IconStub } from "@intentic/ui/testing";

// Sandbox slug the printed restart command names, so it targets this machine's sandbox specifically, and the checkout
// the dev image was built from, which is the folder the restart runs in.
jest.doMock(`../../../../models/sandbox/environment/useEnvironment`, () => ({
    useEnvironment: () => ({ slug: ref(`sandbox-abc123`), localImage: ref({ base: `intentic-sandbox:dev`, root: `/home/ada/intentic` }) }),
}));

// Whether the environment holding that checkout is a connected device, which is what decides between a button here
// and a command for someone to type out there. Evaluated when the card is first imported, below.
const hostId = ref<string | undefined>(undefined);
const severingCalls: string[] = [];
// The daemon's device list, which the card's fallback reads to find a machine already talking to this sandbox:
// empty stands for "nothing to offer", where only the command remains.
const fleet = ref<Device[]>([]);
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useHostHolding: () => hostId,
    useDevices: () => ({ devices: fleet, readAt: ref(0), loaded: ref({ state: `ready` }), refetch: jest.fn() }),
    runSeveringDeviceCommand: (id: string, command: string) => {
        severingCalls.push(`${id}:${command}`);
        return heldRestart ?? Promise.resolve(undefined);
    },
}));
// A restart the test leaves running, so the card can be closed and opened again mid-restart.
let heldRestart: Promise<undefined> | undefined;

const { default: VersionDrift } = await import("./VersionDrift.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");
const { restartExpected } = await import("../../../../models/sandbox/live/sandboxRestart");
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { setDaemonVersion } = await import("../../../../client/sandbox/daemon/useDaemonVersion");
// The contract loads beside the start (daemon/contract.ts), and until it lands route drift reads as no evidence, which
// this card draws as nothing. Every case here is about what the card says once there is evidence, so load it first.
await (await import("../../../../client/sandbox/daemon/contract")).loadContract();

// Baseline daemon level, plus the two ways it can diverge: a missing route, or one with a different shape.
const LEVEL = [...SANDBOX_ROUTE_NAMES];
const SHAPES = { ...sandboxRouteFingerprints() };
const withoutVpn = LEVEL.filter((name) => !name.startsWith(`vpn.`));
const reshaped = (...names: string[]): Record<string, string> => ({ ...SHAPES, ...Object.fromEntries(names.map((name) => [name, `different`])) });

let app: App | undefined;

// Every case runs as a page built from unreleased code: the suite runs under DEV.
const mount = (props: { rebuilding?: boolean; rebuildNeeded?: boolean } = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(VersionDrift, props) });
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, { render: () => null });
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

// What the page offers to copy where it has no button: the chip naming the computer, and the copy itself.
const copied: string[] = [];
const copyCommand = async (el: HTMLElement): Promise<string | undefined> => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Copy command`))?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return copied.pop();
};

const restartButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`);

beforeEach(() => {
    Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText: (text: string) => Promise.resolve(void copied.push(text)) } });
    copied.length = 0;
    resetSandboxScope();
    // Reset to "the dev server hasn't answered", so only the test that asks for it sees an uncompiled contract.
    resetContractFreshness();
    hostId.value = undefined;
    setDaemonVersion(undefined);
    fleet.value = [];
    severingCalls.length = 0;
    heldRestart = undefined;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    forgetOperations();
});

// Which side it blames, most specific cause first. A payload that differs proves only that the two disagree.
const allDifferent = Object.fromEntries(Object.keys(SHAPES).map((name) => [name, `different`]));
it.each([
    { gap: `a route the sandbox lacks`, routes: withoutVpn, prints: SHAPES, says: `Your sandbox is older than this page` },
    { gap: `a payload that differs`, routes: LEVEL, prints: reshaped(`settings.get`), says: `Some parts of this page may not work` },
    { gap: `a route this page has never heard of`, routes: [...LEVEL, `future.feature`], prints: reshaped(`settings.get`), says: `This page is the older of the two.` },
    { gap: `routes on both sides`, routes: [...withoutVpn, `future.feature`], prints: SHAPES, says: `This page and your sandbox are from different versions` },
    { gap: `every payload`, routes: LEVEL, prints: allDifferent, says: `This page and your sandbox are far apart` },
    // This app bundles the contract from source and the sandbox loads it compiled: an edit not rebuilt yet looks like two versions.
    { gap: `an uncompiled contract`, routes: LEVEL, prints: reshaped(`settings.get`), uncompiled: [`settings.get`], says: `Your sandbox hasn't picked up your latest changes` },
])(`says $says for $gap`, ({ routes, prints, uncompiled, says }) => {
    setDaemonRoutes(routes, prints);
    if (uncompiled !== undefined) {
        resetContractFreshness(uncompiled);
    }
    expect(mount().textContent ?? ``).toContain(says);
});

// A rebuild from the checkout ends by restarting onto what it built: offering a second restart over it would race it.
it(`offers no restart while a rebuild that ends in one is under way`, () => {
    hostId.value = `ada-laptop`;
    setDaemonRoutes(withoutVpn, SHAPES);
    const el = mount({ rebuilding: true });
    expect(el.textContent ?? ``).toContain(`Your sandbox is older than this page`);
    expect(restartButton(el)).toBeUndefined();
});

// A page built from unreleased code (Intentic OS's test VM serves the checkout's editor) meeting a sandbox on the newest
// release: "older than this page, update your sandbox" sent the owner to an update that did not exist (2026-12-16).
it(`says the page is ahead of every release when a released sandbox lacks an unreleased page's parts`, () => {
    hostId.value = `ada-laptop`;
    setDaemonVersion(`1.454.0:1`);
    setDaemonRoutes(withoutVpn, SHAPES);
    const el = mount();
    const text = el.textContent ?? ``;
    expect(text).toContain(`This page is newer than any release`);
    expect(text).toContain(`Your sandbox runs 1.454.0`);
    expect(text).not.toContain(`Your sandbox is older than this page`);
    expect(text).not.toMatch(/update your sandbox/i);
    // A sandbox on a release has no checkout to rebuild from, so the dev restart would only fail.
    expect(restartButton(el)).toBeUndefined();
    expect(text).not.toContain(`dev-restart.sh`);
});

it(`says nothing about a newer sandbox while the two still agree`, () => {
    setDaemonRoutes([...LEVEL, `future.feature`], SHAPES);
    expect(mount().textContent?.trim()).toBe(``);
});

it(`runs the restart on the device hosting this sandbox, and offers its command where nothing can reach that checkout`, async () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    // Whole in itself: pasted anywhere on that computer it finds the checkout.
    expect(await copyCommand(mount())).toBe(`sh /home/ada/intentic/_sandbox/sandbox/scripts/dev-restart.sh sandbox-abc123`);
    app?.unmount();
    hostId.value = `ada-laptop`;
    const el = mount();
    expect(el.textContent ?? ``).not.toContain(`Copy command`);
    restartButton(el)?.click();
    // The command name is the whole ask: the argv is the daemon's to build (hosts/device-commands.ts).
    expect(severingCalls).toEqual([`ada-laptop:dev-restart`]);
});

// One PC answering through two doors folds to one machine, so the fallback above is offered — but the reload is a
// `sh` script inside the distro's own filesystem, and the Windows door would hand it to PowerShell.
it(`reloads through the distro's door, not the Windows side of the same PC`, () => {
    const facts = { arch: `x64`, roots: [], hostname: `rog`, machineId: `m-rog-0123456789` };
    fleet.value = [
        {
            key: `rog`,
            label: `rog`,
            hostId: `rog`,
            online: true,
            platform: `windows`,
            facts: { ...facts, os: `Microsoft Windows 11 Home`, shell: `PowerShell 7`, home: `C:\\Users\\ada` },
        },
        {
            key: `rog-wsl`,
            label: `rog-wsl`,
            hostId: `rog-wsl`,
            online: true,
            platform: `linux`,
            facts: { ...facts, os: `Arch Linux`, shell: `/usr/bin/zsh`, home: `/home/ada`, wsl: { distro: `Arch` } },
        },
    ];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    restartButton(el)?.click();
    expect(severingCalls).toEqual([`rog-wsl:dev-restart`]);
});

// Two machines and no reading of which holds this container is a guess, and a reload aimed at the wrong one is a
// restart somebody didn't ask for; the command goes back on screen instead.
it(`offers the command rather than choosing between two connected devices`, async () => {
    fleet.value = [
        { key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true },
        { key: `guest`, label: `guest`, hostId: `guest`, online: true },
    ];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    expect(restartButton(el)).toBeUndefined();
    expect(await copyCommand(el)).toContain(`dev-restart.sh sandbox-abc123`);
});

// The rebuild under these rows ends in this same restart: two commands to copy, each with the same reason under it, was a
// wall over one step (2026-12-27).
it(`leaves the way out to a rebuild that is needed, keeping only the button that works`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    expect(mount({ rebuildNeeded: true }).textContent ?? ``).not.toContain(`Copy command`);
    app?.unmount();
    hostId.value = `ada-laptop`;
    restartButton(mount({ rebuildNeeded: true }))?.click();
    expect(severingCalls).toEqual([`ada-laptop:dev-restart`]);
});

// The restart takes the sandbox down for about a minute, and the reader may open another section meanwhile. Coming back
// must find it still going, with no second press on offer, and the silence it causes must be said to be the restart.
it(`keeps a restart going across the card closing and opening again`, async () => {
    const before = activeSandboxId.value;
    activeSandboxId.value = `sbx-dev`;
    let finish: () => void = () => {};
    heldRestart = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
    hostId.value = `ada-laptop`;
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    let el = mount();
    restartButton(el)?.click();
    expect(restartExpected(`sbx-dev`)?.what).toBe(`Restarting the sandbox`);
    app?.unmount();
    document.body.replaceChildren();

    el = mount();
    await nextTick();
    expect(restartButton(el)).toBeUndefined();
    // The press under way is its own button's word, not a sentence of its own under the rows.
    expect(el.textContent ?? ``).toContain(`Restarting…`);

    finish();
    await heldRestart;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(el.querySelector(`[data-restarted]`)?.textContent).toContain(`Reload page`);
    // Handed to the sandbox's own return, which nothing in this test brings.
    expect(restartExpected(`sbx-dev`)?.what).toBe(`Restarting the sandbox`);
    expect(severingCalls).toEqual([`ada-laptop:dev-restart`]);
    activeSandboxId.value = before;
});

// A brand-new sandbox one release behind this page: every difference is an optional field the page added. That is a
// sandbox working as it should, and the card stays away rather than greeting a new user with "may not work".
describe(`a daemon that sends the second print`, () => {
    const PRINTS = { ...sandboxRoutePrints() };
    const hello = (wireOnly: readonly string[], core: readonly string[] = []): void =>
        setDaemonRoutes(LEVEL, reshaped(...wireOnly, ...core), undefined, {
            rawRoutes: [...RAW_ROUTE_NAMES],
            rawFingerprints: rawRouteFingerprints(),
            prints: {
                ...PRINTS,
                ...Object.fromEntries(wireOnly.map((name) => [name, [`other`, PRINTS[name]?.[1] ?? ``]])),
                ...Object.fromEntries(core.map((name) => [name, [`other`, `other`]])),
            },
        });

    it(`draws nothing when the only differences are optional parts`, () => {
        hello([`settings.get`, `agent.reply`, `agents.transcript`]);
        const text = mount().textContent ?? ``;
        expect(text).not.toContain(`Some parts of this page may not work`);
        expect(text).not.toContain(`May misbehave`);
    });
});
