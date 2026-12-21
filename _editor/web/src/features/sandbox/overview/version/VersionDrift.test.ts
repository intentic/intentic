// Pins the wording the version card's drift rows show for a missing vs. a drifted route, and which side (if any) they blame.
// Two rules the words themselves must keep, both asserted below: nothing a reader sees is written in the vocabulary
// of whoever built this (no "route", "call", "contract", "daemon"), and nothing calls the sandbox's restart a
// RELOAD — that word belongs to the page, and blurring the two sends someone to press F5 at a stale sandbox.
// jsdom: mounts the component tree and reads rendered text.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { RAW_ROUTE_NAMES, rawRouteFingerprints, SANDBOX_ROUTE_NAMES, sandboxRouteFingerprints, sandboxRoutePrints } from "@intentic/sandbox-contract";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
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
    useDevices: () => ({ devices: fleet, readAt: ref(0), error: ref(undefined), isLoading: ref(false), refetch: jest.fn() }),
    runSeveringDeviceCommand: (id: string, command: string) => {
        severingCalls.push(`${id}:${command}`);
        return heldRestart ?? Promise.resolve(undefined);
    },
}));
// A restart the test leaves running, so the card can be closed and opened again mid-restart.
let heldRestart: Promise<undefined> | undefined;

const { default: VersionDrift } = await import("./VersionDrift.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");
const { forgetRestarts, restartExpected } = await import("../../../../models/sandbox/live/sandboxRestart");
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

// Every case runs as a page built from unreleased code (the suite runs under DEV) unless it passes `pageUnreleased: false`.
const mount = (props: { rebuilding?: boolean; pageUnreleased?: boolean } = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(VersionDrift, props) });
    app.component(`Icon`, IconStub);
    // NO GLOBAL `Button` STUB. The card imports <Button> itself, so a stub here never reached one — but <Row>
    // builds its own headline as `<component :is="'button'">`, and Vue resolves that string against registered
    // components before falling back to the element. A component called `Button` therefore swallowed every row
    // header on this card, slots and all, and the rows rendered as empty buttons.
    // Registered app-wide by the router plugin in the real app; the connect offer below is a link.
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

// A part of the app's chip on the card, by its name.
const chip = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>(`button[aria-haspopup]`)].find((button) => button.textContent?.trim() === label);

beforeEach(() => {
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
    forgetRestarts();
});

it(`says nothing at all while the two builds agree`, () => {
    setDaemonRoutes(LEVEL, SHAPES);
    expect(mount().textContent?.trim()).toBe(``);
});

it(`names the sandbox as behind only when a missing route proves it`, () => {
    setDaemonRoutes(withoutVpn, SHAPES);
    const text = mount().textContent ?? ``;
    expect(text).toContain(`Your sandbox is older than this page`);
    // The area reads as the product names it, on the line of its kind; where it lives waits in its chip's popover.
    expect(text).toContain(`Not available`);
    expect(chip(`VPN`)).toEqual(expect.any(HTMLButtonElement));
    expect(text).not.toContain(`this sandbox's VPN connection`);
    expect(text).not.toMatch(/reload this page/i);
    // Never the count of internal endpoints, which means nothing here.
    expect(text).not.toContain(`${LEVEL.length - withoutVpn.length} missing`);
});

// "Routes disagree" named the mechanism and nothing else. Both sides make the SAME calls here; what they can't agree
// on is what travels inside one — which is the whole reason a screen can look fine and still save nothing.
it(`refuses to name a side when only the payloads disagree`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const text = mount().textContent ?? ``;
    expect(text).toContain(`Some parts of this page may not work`);
    expect(text).toContain(`Sandbox settings`);
    expect(text).toContain(`May misbehave`);
    expect(text).not.toContain(`Your sandbox is older than this page`);
});

// The title says what is wrong and the button fixes it. A paragraph saying the title again, then which machine the
// sandbox runs on, was three lines under it (2026-12-15); the machine is the Restart button's hover.
it(`draws no paragraph under a title that already says it all`, () => {
    hostId.value = `ada-laptop`;
    setDaemonRoutes(withoutVpn, SHAPES);
    const el = mount();
    expect(el.textContent ?? ``).not.toContain(`ada-laptop`);
    expect(el.querySelector(`[data-version-drift] p`)).toBeNull();
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(true);
});

// A rebuild from the checkout ends by restarting onto what it built: offering a second restart over it would race it.
it(`offers no restart while a rebuild that ends in one is under way`, () => {
    hostId.value = `ada-laptop`;
    setDaemonRoutes(withoutVpn, SHAPES);
    const el = mount({ rebuilding: true });
    expect(el.textContent ?? ``).toContain(`Your sandbox is older than this page`);
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(false);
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
    expect(chip(`VPN`)).toEqual(expect.any(HTMLButtonElement));
    // A sandbox on a release has no checkout to rebuild from, so the dev restart would only fail.
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(false);
    expect(text).not.toContain(`dev-restart.sh`);
});

it(`still blames the sandbox when the page is a release`, () => {
    setDaemonVersion(`1.449.0:1`);
    setDaemonRoutes(withoutVpn, SHAPES);
    const text = mount({ pageUnreleased: false }).textContent ?? ``;
    expect(text).toContain(`Your sandbox is older than this page`);
    expect(text).not.toContain(`newer than any release`);
});

// A dev sandbox (0.0.0) is built from a checkout too: a restart onto the newer code is its fix, as before.
it(`keeps the restart for a sandbox built from a checkout`, () => {
    hostId.value = `ada-laptop`;
    setDaemonVersion(`0.0.0:1`);
    setDaemonRoutes(withoutVpn, SHAPES);
    const el = mount();
    expect(el.textContent ?? ``).toContain(`Your sandbox is older than this page`);
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(true);
});

// Each kind is said once, as its line's label, never once per part of the app.
it(`says each kind of gap once, however many parts it reaches`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`, `agents.list`, `sessions.list`));
    const text = mount().textContent ?? ``;
    expect(text.match(/May misbehave/g)).toHaveLength(1);
    for (const label of [`Sandbox settings`, `The fleet`, `Conversations`]) {
        expect(chip(label)).toEqual(expect.any(HTMLButtonElement));
    }
});

// The vocabulary rule, enforced rather than trusted: these are the words that made two earlier versions of this card
// unreadable to everyone who had not written the contract. They may live in the evidence drawer, never in the report.
it(`says nothing in the vocabulary of whoever built it`, () => {
    setDaemonRoutes(withoutVpn, reshaped(`settings.get`));
    const text = mount().textContent ?? ``;
    for (const word of [`route`, `contract`, `daemon`, `endpoint`, `schema`, `payload`, `compiled`, `working tree`]) {
        expect(text.toLowerCase()).not.toContain(word);
    }
});

// The sandbox restarts; nothing on the card duplicates F5 as a button.
it(`never calls restarting the sandbox a reload`, () => {
    hostId.value = `ada-laptop`;
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    const text = el.textContent ?? ``;
    expect(text).toContain(`Restart sandbox`);
    expect(text).not.toMatch(/reload (the )?sandbox/i);
    expect([...el.querySelectorAll(`button`)].map((button) => button.textContent)).not.toContain(`Reload page`);
});

// One shared schema reaches dozens of routes across areas that have nothing to do with each other; the card groups
// them into one feature row rather than naming each wire.
it(`groups many drifted routes into one feature row`, () => {
    const agentRoutes = Object.keys(SHAPES).filter((name) => name.startsWith(`agent.`));
    expect(agentRoutes.length).toBeGreaterThan(1);
    setDaemonRoutes(LEVEL, reshaped(...agentRoutes));
    const text = mount().textContent ?? ``;
    expect(chip(`Running a turn`)).toEqual(expect.any(HTMLButtonElement));
    expect(text).toContain(`May misbehave`);
    expect(text).not.toMatch(/\d+ features? affected/);
});

// The dotted route names are the evidence, not the report: they used to be all the card said, and now they are what
// a chip opens, under where that part lives and the sentence that says what that kind of gap costs.
it(`keeps the route names behind the chip, with what the gap costs`, () => {
    const agentRoute = Object.keys(SHAPES).find((name) => name.startsWith(`agent.`));
    expect(agentRoute).toEqual(expect.any(String));
    setDaemonRoutes(LEVEL, reshaped(agentRoute!));
    expect(document.body.textContent ?? ``).not.toContain(agentRoute!);
    mount();

    chip(`Running a turn`)?.click();
    return nextTick().then(() => {
        const text = document.body.textContent ?? ``;
        expect(text).toContain(agentRoute!);
        expect(text).toContain(`sending, stopping and following a turn`);
        expect(text).toContain(`The two sides expect slightly different things here.`);
        expect(text).not.toContain(`Everything else works`);
        expect(text).not.toContain(`Still showing`);
    });
});

// The case the old threshold answered with silence: every route disagreeing is a different build, not a feature list.
// It is also the one case a row per area is a wall rather than a list, so the rows stand down to one sentence.
it(`calls a total disagreement one mismatch rather than naming every area`, () => {
    const allDifferent = Object.fromEntries(Object.keys(SHAPES).map((name) => [name, `different`]));
    setDaemonRoutes(LEVEL, allDifferent);
    const text = mount().textContent ?? ``;
    expect(text).toContain(`This page and your sandbox are far apart`);
    expect(text).toContain(`Nearly every part of the app is affected, so they aren't listed one by one.`);
    expect(text).toContain(`This page and your sandbox are far apart`);
    // Not forty chips: the name of one that would otherwise be listed.
    expect(chip(`Files`)).toBeUndefined();
});

// The dev case the card used to misdiagnose: this app bundles the contract from source, the sandbox loads it compiled,
// and an edit that has not been rebuilt looks exactly like two versions disagreeing.
it(`names an uncompiled contract as the cause`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    resetContractFreshness([`settings.get`]);
    const el = mount();
    const text = el.textContent ?? ``;
    expect(text).toContain(`Your sandbox hasn't picked up your latest changes`);
    expect(text).not.toContain(`Some parts of this page may not work`);
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Reload page`)).toBe(false);
});

// A tab left open across a sandbox update: harmless on its own, and the one direction the old card could never name.
it(`names this page as the older side when the sandbox offers routes it has never heard of`, () => {
    setDaemonRoutes([...LEVEL, `future.feature`], reshaped(`settings.get`));
    expect(mount().textContent ?? ``).toContain(`This page is the older of the two.`);
});

// Each side holding routes the other lacks: two branches, not two points on one line, and no single reload fixes it.
it(`calls a two-way gap a fork rather than naming either side as behind`, () => {
    setDaemonRoutes([...withoutVpn, `future.feature`], SHAPES);
    const text = mount().textContent ?? ``;
    expect(text).toContain(`This page and your sandbox are from different versions`);
    expect(text).toContain(`a restart alone won't settle it`);
    // Both directions get a line of their own, since they are different failures: one feature is gone, one is unused.
    expect(text).toContain(`Not available`);
    expect(text).toContain(`Not used yet`);
    expect(text).not.toContain(`Your sandbox is older than this page`);
    expect(text).not.toContain(`This page is the older of the two.`);
});

it(`says nothing about a newer sandbox while the two still agree`, () => {
    setDaemonRoutes([...LEVEL, `future.feature`], SHAPES);
    expect(mount().textContent?.trim()).toBe(``);
});

it(`prints the restart for THIS sandbox, not an image rebuild, when nothing can reach that checkout`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    const text = el.textContent ?? ``;
    expect(text).toContain(`dev-restart.sh sandbox-abc123`);
    expect(text).not.toContain(`build:sandbox`);
    expect(el.querySelector(`.ui-code`)).not.toBeNull();
});

// The machine is connected, so the reload is ours to run: a button, and no command block to copy from.
it(`runs the reload on the device hosting this sandbox instead of printing it`, async () => {
    hostId.value = `ada-laptop`;
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    const reload = [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`);
    expect(reload).toEqual(expect.any(HTMLButtonElement));
    expect(el.textContent ?? ``).not.toContain(`dev-restart.sh`);
    expect(el.querySelector(`.ui-code`)).toBeNull();

    reload?.click();
    // The command name is the whole ask: the argv is the daemon's to build (hosts/device-commands.ts).
    expect(severingCalls).toEqual([`ada-laptop:dev-restart`]);
});

// Which machine runs this sandbox is read off the very payload a behind daemon disagrees about, so the button that
// fixes it must not be gated on that answer alone: one online device is the only machine it could be.
it(`reloads on the one connected device when nothing claims to run this sandbox`, async () => {
    fleet.value = [{ key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true }];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    const reload = [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`);
    reload?.click();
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
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`)?.click();
    expect(severingCalls).toEqual([`rog-wsl:dev-restart`]);
});

// The machine is connected; which of its shells the owner connected it through is not the reader's problem. The
// daemon crosses into the distro from the Windows door, so the button is offered rather than withheld.
it(`offers the reload on a PC connected only on its Windows side`, () => {
    fleet.value = [
        {
            key: `rog`,
            label: `rog`,
            hostId: `rog`,
            online: true,
            platform: `windows`,
            facts: { os: `Microsoft Windows 11 Home`, arch: `x64`, shell: `PowerShell 7`, home: `C:\\Users\\ada`, roots: [], hostname: `rog` },
        },
    ];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`)?.click();
    expect(severingCalls).toEqual([`rog:dev-restart`]);
});

// Two machines and no reading of which holds this container is a guess, and a reload aimed at the wrong one is a
// restart somebody didn't ask for; the command goes back on screen instead.
it(`prints the command rather than choosing between two connected devices`, () => {
    fleet.value = [
        { key: `ada-laptop`, label: `ada-laptop`, hostId: `ada-laptop`, online: true },
        { key: `guest`, label: `guest`, hostId: `guest`, online: true },
    ];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const el = mount();
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(false);
    expect(el.textContent ?? ``).toContain(`dev-restart.sh sandbox-abc123`);
});

// The case the command block was hiding: a machine is already syncing this sandbox, so the reason there is no
// button is a card away, and saying so is worth more than the command it sits under.
it(`offers to connect the machine already syncing this sandbox`, () => {
    fleet.value = [
        {
            key: `radarsu-rog`,
            label: `radarsu-rog`,
            platform: `linux`,
            sync: { machine: `radarsu-rog`, mode: `sync` },
            report: {
                hostname: `radarsu-rog`,
                os: `linux`,
                // Keyed as the sync agent keys it, which is docker's slug plus the zone.
                pairings: [{ sandboxId: `sandbox-abc123-fra`, mode: `sync`, localDir: `/home/ada/work` }],
                ports: [],
                agent: { running: true },
                capturedAt: 0,
            },
        },
    ];
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    const text = mount().textContent ?? ``;
    expect(text).toContain(`radarsu-rog`);
    expect(text).toContain(`syncs this sandbox but is not connected as a device`);
    // What connecting buys, said by this card: the restart it cannot offer yet.
    expect(text).toContain(`this becomes a button.`);
    // The command stays: connecting is an offer, not a precondition for getting out of this state now.
    expect(text).toContain(`dev-restart.sh sandbox-abc123`);
});

// Nothing to offer, so nothing is said: an invitation to connect a machine that isn't there is noise.
it(`says nothing about connecting when no machine syncs this sandbox`, () => {
    setDaemonRoutes(LEVEL, reshaped(`settings.get`));
    expect(mount().textContent ?? ``).not.toContain(`not connected as a device`);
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
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Restart sandbox`)?.click();
    expect(restartExpected(`sbx-dev`)?.what).toBe(`Restarting the sandbox`);
    app?.unmount();
    document.body.replaceChildren();

    el = mount();
    await nextTick();
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Restart sandbox`)).toBe(false);
    // The press under way is its own button's word, not a sentence of its own under the rows.
    expect(el.textContent ?? ``).toContain(`Restarting…`);

    finish();
    await heldRestart;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(el.textContent ?? ``).toContain(`Done on ada-laptop`);
    // Handed to the sandbox's own return, which nothing in this test brings.
    expect(restartExpected(`sbx-dev`)?.untilAnswered).toBe(true);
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

    it(`lists the optional parts on a line of their own once something real disagrees`, () => {
        hello([`settings.get`], [`vpn.list`]);
        const text = mount().textContent ?? ``;
        expect(text).toContain(`Some parts of this page may not work`);
        expect(text).toContain(`May misbehave`);
        expect(text).toContain(`Small differences`);
    });
});
