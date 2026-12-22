// What the sandbox tells its owner it needs. One regression: a reader whose one model was an endpoint was told the
// agent could not run a turn, which sent them off to connect an account they did not need, on a list that never
// consulted the endpoint half at all.
import "@intentic/testing/dom";
import { accountsLoaded, providerAccounts, translatorAccounts } from "../../../models/providers/providerAccounts";
import { acpProviders, endpointProviders, endpointsLoaded } from "../../../models/providers/providerCatalog";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import { effectScope, shallowRef } from "vue";
import type { ServedSettings } from "@intentic/sandbox-contract/schemas/settings";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import type { CiDiskTrouble } from "@intentic/sandbox-contract/schemas/ci-disk";
import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../app/storage/activeSandbox";

// The seams this list reads besides the accounts: each is a live query elsewhere, and none of them decides
// whether a turn can run, which is the only question these tests ask.
// The computers the daemon told the owner are gone (HostSummary.away): none unless a test says so.
const awayComputers = shallowRef<{ id: string; since: number; left?: { removing: `agent` | `link`; reason: string } }[]>([]);
// The computers whose CI disk the daemon told them is not kept (HostSummary.ciDisk): none unless a test says so.
const ciDisks = shallowRef<({ id: string } & CiDiskTrouble)[]>([]);
jest.doMock(`../../../models/sandbox/devices/useDevices`, () => ({
    useSyncHealth: () => ({ stoppedOn: { value: [] }, heldPorts: { value: [] } }),
    useAwayComputers: () => awayComputers,
    useCiDisks: () => ciDisks,
}));
// An approved recipe not yet built, only where a test says so; and the hosted build of it, none unless a test starts one.
const pending: { value: { hash: string; content: string } | undefined } = { value: undefined };
jest.doMock(`../../../models/sandbox/environment/useEnvironment`, () => ({ useEnvironment: () => ({ pending, proposal: { value: undefined }, slug: { value: `demo` } }) }));
// Whether the waiting change can go in without a restart, and an apply under way: neither unless a test says so.
const liveOffered: { value: boolean } = { value: false };
const liveWait: { value: { phase: `rebuilding` } | undefined } = { value: undefined };
// allow(editor-module-mock): the live verdict reads the machines list and /environment off the network; here only which row it picks.
jest.doMock(`../../capabilities/connect/hosts/useLiveApply`, () => ({ useLiveApply: () => ({ applies: liveOffered, wait: liveWait }) }));
const hostedBuild: { value: { state: `building`; hash: string; startedAt: string } | undefined } = { value: undefined };
jest.doMock(`../secrets/useHostedBuild`, () => ({ useHostedBuild: () => ({ build: hostedBuild, applied: { value: undefined } }) }));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: { value: { id: `sb1`, hosted: { region: `iad`, warm: true } } }, reachable: { value: true } }),
}));
// No update unless a test offers one.
const update = { available: false, staged: false };
// Work held here alone, with no repository to push it to, only where a test says so.
const unbacked = { value: false };
jest.doMock(`./backup/useUnbackedWork`, () => ({ useUnbackedWork: () => ({ unbacked }) }));
jest.doMock(`../../../models/sandbox/useSandboxVersion`, () => ({
    useSandboxVersion: () => ({ updateAvailable: { value: update.available }, updateStaged: { value: update.staged } }),
}));

// The settings' GPU part: nothing paused unless a test says the host reported a GPU reset.
const gpu: Partial<ServedSettings["gpu"]> = {};
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings: { value: { gpu: { shells: `on-request`, ...gpu } } } }),
}));
// The disk watch's last reading, none unless a test sets one.
const disk = shallowRef<DiskPressure | undefined>();
jest.doMock(`./storage/useDiskPressure`, () => ({ useDiskPressure: () => ({ pressure: disk }) }));
// The Messages tab's threads: nothing unread and no contact request waiting unless a test says so.
const unreadThreads = shallowRef(0);
const contactRequests = shallowRef(0);
jest.doMock(`../../../models/messages/useMessages`, () => ({ useThreads: () => ({ unread: unreadThreads, requests: contactRequests }) }));

// What the Connections page recommends for the Extension tile: nothing unless a test offers a moved extension.
const extensionOffer = shallowRef<{ entry: string; evidence: string; reason: string; prefill: Record<string, string> } | undefined>();
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({ recommendationFor: (tile: string) => (tile === `extension` ? extensionOffer.value : undefined) }),
}));

const KEY = { id: `endpoint/gemini`, label: `Gemini`, kind: `endpoint` } as const;

// A sandbox that has finished reading both halves and holds no credential of any kind: the state a new workspace
// opens in, and the only one where the warning is the truth.
beforeEach(() => {
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    acpProviders.value = [];
    endpointProviders.value = [];
});

afterEach(() => {
    awayComputers.value = [];
    ciDisks.value = [];
    extensionOffer.value = undefined;
    delete gpu.pausedFor;
    disk.value = undefined;
    unreadThreads.value = 0;
    contactRequests.value = 0;
    pending.value = undefined;
    hostedBuild.value = undefined;
    liveOffered.value = false;
    liveWait.value = undefined;
    unbacked.value = false;
    update.available = false;
    update.staged = false;
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    acpProviders.value = [];
    endpointProviders.value = [];
});

// The sandbox the reader is in, whose settings every row opens.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;
const settingsAt = (tab?: string, hash?: string): string => insidePath(BOX, page.sandboxSettings(tab, { hash }));

// The list as a surface holds it: inside a scope, as a component's setup is, which its clock is disposed with.
const attention = async () => {
    const { useSandboxAttention } = await import(`./sandboxAttention`);
    return effectScope().run(() => useSandboxAttention())!;
};

// `needs`, not `notes`: this is the half that claims something is owed, and the half the mobile menu heads with.
const messages = async (): Promise<string[]> => (await attention()).needs.value.map((item) => item.message);

const NO_ACCOUNT = `No AI account connected, the agent can't run a turn`;

it(`says an empty sandbox cannot run a turn`, async () => {
    expect(await messages()).toContain(NO_ACCOUNT);
});

// An API key is an endpoint, not an account, so the account half alone cannot see it.
it(`stays quiet while an API key can run a turn`, async () => {
    endpointProviders.value = [KEY];
    expect(await messages()).not.toContain(NO_ACCOUNT);
});

// Claiming "no account" before the endpoint read lands is the same false wall, one beat earlier.
it(`withholds the claim until both halves of the read have landed`, async () => {
    endpointsLoaded.value = false;
    expect(await messages()).not.toContain(NO_ACCOUNT);
});

it(`stays quiet for a stored provider account`, async () => {
    providerAccounts.value = {
        ...providerAccounts.value,
        claude: [{ id: `acc1`, label: `Claude Max`, connectedAt: Date.now() }],
    };
    const shown = await messages();
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    expect(shown).not.toContain(NO_ACCOUNT);
});

it(`stays quiet for a translator subscription`, async () => {
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `g`, label: `Google` }] };
    const shown = await messages();
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [] };
    expect(shown).not.toContain(NO_ACCOUNT);
});

// The switcher's update row clicked five times while already on the sandbox's settings, going nowhere: both update notes point at
// the update card's own button, which the switcher scrolls to and focuses once the page is there.
it(`points both update notes at the update's own button rather than at the page`, async () => {
    update.available = true;
    expect((await attention()).notes.value.map((item) => item.to)).toEqual([settingsAt(undefined, UPDATE_ACTION_ANCHOR)]);
    update.staged = true;
    expect((await attention()).notes.value.map((item) => [item.to, item.badges])).toEqual([[settingsAt(undefined, `sandbox-update-action`), true]]);
});

// "No repository to push this work to" landed on Environment with nothing saying where the fix was, and its reader
// clicked it twice: it points at the Publish row, which says what it needs and links to connecting it.
it(`points the missing repository at the Publish row, not at the page`, async () => {
    unbacked.value = true;
    expect((await attention()).needs.value.find((item) => item.message === `No repository to push this work to`)?.to).toBe(
        settingsAt(`environment`, PUBLISH_ANCHOR),
    );
});

// "Rebuild needed" for an hour, its reader clicking the Environment card's tabs and refresh without finding the rebuild:
// the row points at the rebuild step itself, and carries the press a surface may offer beside it.
it(`points the rebuild at the card's rebuild step, with the press beside it`, async () => {
    pending.value = { hash: `h1`, content: `RUN true` };
    const row = (await attention()).needs.value.find((item) => item.message === `Rebuild needed to finish setting up your new connections`);
    expect([row?.to, row?.action]).toEqual([settingsAt(`environment`, `sandbox-rebuild`), `rebuild`]);
});

// A build the platform is running is nothing owed: the row stops asking for one and says it is under way.
it(`says the environment is building instead of asking for a rebuild while one runs`, async () => {
    pending.value = { hash: `h1`, content: `RUN true` };
    hostedBuild.value = { state: `building`, hash: `h1`, startedAt: new Date().toISOString() };
    const list = await attention();
    expect(list.needs.value.map((item) => item.message)).not.toContain(`Rebuild needed to finish setting up your new connections`);
    expect(list.notes.value.map((item) => [item.message, item.to])).toEqual([
        [`Your sandbox's new environment is building`, settingsAt(`environment`, `sandbox-rebuild`)],
    ]);
});

// Where the change can go into the running sandbox the card's step is "Apply now", so the row names it, with no rebuild
// press beside it; an apply under way is a note, owed by nobody.
it(`names the apply where the waiting change can go in live, and stops asking while it runs`, async () => {
    pending.value = { hash: `h1`, content: `RUN true` };
    liveOffered.value = true;
    const row = (await attention()).needs.value.find((item) => item.to === settingsAt(`environment`, `sandbox-rebuild`));
    expect([row?.message, row?.action]).toEqual([`Approved environment changes are ready to apply`, undefined]);

    liveWait.value = { phase: `rebuilding` };
    const list = await attention();
    expect(list.needs.value.some((item) => item.to === settingsAt(`environment`, `sandbox-rebuild`))).toBe(false);
    expect(list.notes.value.map((item) => item.message)).toEqual([`Your sandbox's new environment is building`]);
});

// rog, 2026-11-02: the GPU hung under an agent's page and the PC powered off. The daemon pauses GPU work and only the
// owner's resume lifts it, so the owner is told first.
it(`heads the list with GPU work paused after the computer reported a GPU reset`, async () => {
    gpu.pausedFor = `rog reported a GPU reset at 2026-11-02T19:30:52Z (LiveKernelEvent 141).`;
    const needs = (await attention()).needs.value;
    expect(needs[0]).toEqual({
        icon: `exclamation-triangle`,
        tone: `warning`,
        message: `GPU work is paused after your computer reported a GPU reset`,
        to: settingsAt(),
        kind: `needs`,
    });
    delete gpu.pausedFor;
    expect(await messages()).not.toContain(`GPU work is paused after your computer reported a GPU reset`);
});

// 2026-11-02: shinobi's disk reached 0 MB free and the only word was Claude Code's own banner. Under 10% the row heads
// the list, says what is left, what the sandbox already removed and what holds the most, and carries the clean press.
it(`heads the list with a nearly full disk, saying what went and what holds the most`, async () => {
    const GB = 1_000_000_000;
    disk.value = {
        level: `low`,
        freeBytes: 80 * GB,
        totalBytes: 1000 * GB,
        measuredAt: 1,
        reaped: { bytes: 12 * GB, checkouts: 3, at: 1 },
        using: [{ id: `buildOutputs`, bytes: 400 * GB }],
    };
    unbacked.value = true;
    const needs = (await attention()).needs.value;
    expect(needs[0]).toMatchObject({ to: settingsAt(undefined, `sandbox-storage`), action: `clean`, kind: `needs`, tone: `warning` });
    expect(needs[0]?.message).toMatch(
        /^The disk is nearly full: .+ free \(8%\); removed .+ of build output from 3 finished checkouts; Build output in checkouts holds the most \(.+\)$/,
    );
});

// Between 10% and 15% the daemon is making room by itself: nothing to ask of the owner.
it(`says nothing of a disk the sandbox is still clearing by itself`, async () => {
    disk.value = { level: `reaping`, freeBytes: 120, totalBytes: 1000, measuredAt: 1, using: [] };
    expect((await attention()).needs.value.map((item) => item.action)).not.toContain(`clean`);
});

// 2026-11-23: e-urzad and prawo left the image for their own repositories. A sandbox that used one is told where its
// install waits, on the Extension tile, rather than finding the tool gone.
it(`points an extension that moved out at the Extension tile's prefilled install`, async () => {
    extensionOffer.value = {
        entry: `extension`,
        evidence: `capability office-ezd (ezd-rp)`,
        reason: `e-Urząd moved to its own repository`,
        prefill: { url: `https://github.com/intentic/extension-e-urzad`, ref: `8ed58cf0cfa230e4301382007866e10101d66fa9` },
    };
    const row = (await attention()).needs.value.find((item) => item.message.startsWith(`e-Urząd moved`));
    expect([row?.message, row?.to]).toEqual([
        `e-Urząd moved to its own repository: install it from there to keep using it`,
        insidePath(BOX, page.capabilities(`extension`)),
    ]);
});

// What other sandboxes sent waits on the Messages tab (drops arrive as messages now, and the Overview's Received card that
// held them is gone): unread threads counted by thread, pointing at the Inbox, and contact requests at Contacts.
it(`counts unread threads and points at the Messages tab's Inbox`, async () => {
    unreadThreads.value = 2;
    const row = (await attention()).needs.value.find((item) => item.icon === `envelope`);
    expect([row?.count, row?.to, row?.message]).toEqual([2, insidePath(BOX, page.messages()), `2 unread message threads`]);
});

it(`counts contact requests waiting on a maintainer and points at Messages`, async () => {
    contactRequests.value = 1;
    const row = (await attention()).needs.value.find((item) => item.icon === `users`);
    expect([row?.count, row?.to, row?.message]).toEqual([1, insidePath(BOX, page.messages()), `1 sandbox asks to be a contact`]);
});

it(`says nothing of messages while none waits`, async () => {
    const icons = (await attention()).needs.value.map((item) => item.icon);
    expect(icons).not.toContain(`envelope`);
    expect(icons).not.toContain(`users`);
});

// A computer gone is owed something: what was booked on it waits. Said with what it said as it went, else since when it
// has been away, and gone from the list as soon as the roster stops saying so.
it(`names each computer the owner was told is gone, with what it said as it went`, async () => {
    const hour = 3_600_000;
    awayComputers.value = [
        { id: `jurek`, since: Date.now() - 2 * hour, left: { removing: `agent`, reason: `ic uninstall (Remove everything)` } },
        { id: `omen`, since: Date.now() - 20 * hour },
    ];
    const away = (await attention()).needs.value.filter((item) => item.to === insidePath(BOX, page.devices()));
    expect(away.map((item) => item.message)).toEqual([`jurek was uninstalled 2h ago: ic uninstall (Remove everything)`, `omen has been away, last connected 20h ago`]);
    awayComputers.value = [];
    expect(await messages()).not.toContain(`omen has been away, last connected 20h ago`);
});

// omen's runners stood still for a full drive that nothing on screen had said was filling.
it(`names each computer whose CI disk is not kept, with what is left on it`, async () => {
    const hour = 3_600_000;
    const drive = { drive: `C:`, freeBytes: 48_000_000_000, totalBytes: 952_000_000_000 };
    ciDisks.value = [
        { id: `omen`, kind: `stopped`, since: Date.now() - 49 * hour, ...drive },
        { id: `radarsu-server`, kind: `unkept`, since: Date.now(), ...drive, drive: `/` },
    ];
    const rows = (await attention()).needs.value.filter((item) => item.icon === `database`);
    expect(rows.map((item) => item.to)).toEqual([insidePath(BOX, page.devices()), insidePath(BOX, page.devices())]);
    expect(rows[0]?.message).toMatch(/^CI disk upkeep on omen stopped, last report 2d ago, \S+ \S+ free on C:$/u);
    expect(rows[1]?.message).toMatch(/^Nothing keeps the CI disk of radarsu-server, /u);
});
