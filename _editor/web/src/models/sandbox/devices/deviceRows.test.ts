import { listedDevice } from "../../../testing/listedDevice";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { deviceAttention } from "./deviceAttention";
import {
    batchable,
    batchActions,
    boardBody,
    type DeviceRow,
    deviceRow,
    deviceState,
    deviceSwitches,
    deviceSyncingSandbox,
    deviceTone,
    folderOwner,
    machineRow,
    machineRows,
    machineState,
    machineVerdict,
    managerOf,
    notOnAccount,
    rowMatches,
    withSandboxNames,
} from "./deviceRows";
import { selectedKey } from "./deviceLinks";
import { manageBlock } from "./deviceFacts";

// The board's and the device page's shared rules, checked without mounting either: which machine reads as
// live, what a card says about it, and what it wants from the reader.

// One instant for every judgement below, so a threshold is crossed on purpose. It stands for when the reading
// landed here (readAt), which is what every freshness rule is measured against.
const NOW = 1_700_000_000_000;

type Report = NonNullable<Device[`report`]>;

// A live loop: `agentStalled` reads `lastTickAt`, so a fixture without one is neither live nor stalled.
const report = (overrides: Partial<Report> = {}): Report => ({
    hostname: `rog`,
    os: `linux`,
    pairings: [],
    ports: [],
    agent: { running: true, lastTickAt: NOW },
    capturedAt: NOW,
    ...overrides,
});

// A connected, reachable, currently-reporting machine: the shape every case below varies one fact of.
const device = (overrides: Partial<Device> = {}): Device =>
    listedDevice({
        key: `rog`,
        label: `rog`,
        hostId: `host-rog`,
        online: true,
        report: report(),
        ...overrides,
    });

// What the machine said about itself, across both of its answers: folders and ports from its report, containers from
// the host door's own list, which rides the row because it answers to its own switch.
type Held = Partial<Report> & { sandboxes?: Device[`sandboxes`] };

// Two axes, kept apart: what the daemon says about the machine, and what the machine said about itself.
const row = (overrides: Partial<Device> = {}, held: Held = {}) => {
    const { sandboxes, ...reported } = held;
    return deviceRow(device({ report: report(reported), ...(sandboxes === undefined ? {} : { sandboxes }), ...overrides }), undefined);
};

// The board and its tally read machines; a lone device is a machine of one environment, keyed as itself.
const card = (entry: DeviceRow) => machineRow([entry], entry.device);

// which machine reads as live

// A copy the daemon held past a minute, of a machine that answered the ask sent to renew it, is live (deviceFacts.ts).
test(`keeps a machine that answers every ask live, however old the copy it was served`, () => {
    const answering = device({ report: report({ capturedAt: NOW - 70_000 }), silentFor: 0 });
    expect(deviceState(answering, NOW)).toBe(`live`);
    expect(deviceTone(answering, NOW)).toBe(`success`);
    expect(deviceState(device({ silentFor: 61_000 }), NOW)).toBe(`gone quiet`);
});

test(`agrees with itself about a dead loop: the word is amber, so it cannot read "live"`, () => {
    const dead = device({ report: report({ agent: { running: false } }) });
    expect(deviceState(dead, NOW)).toBe(`needs attention`);
    expect(deviceTone(dead, NOW)).toBe(`warning`);
});

// A pass against one slow sandbox takes minutes and is healthy all the while; the agent restarts a loop that truly
// stopped moving by itself, so only one past that restart's deadline is anybody's errand (rog, 2026-10-21).
test(`calls a loop that moved minutes ago live, not stalled`, () => {
    const slow = device({ report: report({ agent: { running: true, lastTickAt: NOW - 5 * 60_000 } }) });
    expect(deviceState(slow, NOW)).toBe(`live`);
    expect(deviceTone(slow, NOW)).toBe(`success`);
});

// The verdict is a function of the reading and its arrival, never of the clock: a reading that was fresh when it
// landed stays fresh however long the list is held, and only one that arrives already old reads as quiet.
test(`judges a machine as of the reading's arrival, not as of now`, () => {
    const fresh = device({ report: report({ capturedAt: NOW }) });
    expect(deviceState(fresh, NOW)).toBe(`live`);
    // The same reading handed over an hour after the machine took it: that machine really has gone quiet.
    expect(deviceState(fresh, NOW + 60 * 60_000)).toBe(`gone quiet`);
});

// `lastSeen` is stamped when the socket drops, so its age is the age of the silence: seconds of it is what
// restarting an agent looks like from here, and calling that offline is a verdict the next reading undoes.
test(`calls a machine whose socket just dropped reconnecting, not offline`, () => {
    const dropped = device({ gap: `offline`, online: false, report: undefined, lastSeen: NOW - 3_000 });
    expect(deviceState(dropped, NOW)).toBe(`reconnecting`);
    // The same colour as offline: only the word is wrong while a machine is coming back, never the rank.
    expect(deviceTone(dropped, NOW)).toBe(`neutral`);
    expect(deviceState({ ...dropped, lastSeen: NOW - 60_000 }, NOW)).toBe(`offline`);
});

// one PC, several doors

// The Windows side and the distro on it: separate agents and separate doors, one machine (the id the Windows side hands
// the distro's agent), one engine. The hostname they share is not what joins them.
const ROG = `m-0f0e0d0c-0b0a-4908-8706-050403020100`;
const WINDOWS: Device[`facts`] = {
    machineId: ROG,
    os: `Microsoft Windows 11 Home`,
    arch: `x64`,
    shell: `PowerShell 7`,
    home: `C:\\Users\\radar`,
    roots: [],
    hostname: `rog`,
    wslDistros: [`Arch`, `Ubuntu`],
};
const ARCH: Device[`facts`] = {
    machineId: ROG,
    os: `Arch Linux`,
    arch: `x64`,
    shell: `/usr/bin/zsh`,
    home: `/home/radarsu`,
    roots: [],
    hostname: `rog`,
    wsl: { distro: `Arch` },
};

const CONTAINERS: Device[`sandboxes`] = [{ slug: `work-abc`, container: `sandbox-work-abc`, running: true, image: `img:1` }];

const pc = () =>
    machineRows(
        [
            device({
                key: `rog-wsl`,
                label: `rog-wsl`,
                hostId: `rog-wsl`,
                facts: ARCH,
                sandboxes: CONTAINERS,
                report: report({ os: `linux`, wsl: { distro: `Arch` }, pairings: PAIRED.pairings, ports: PAIRED.ports }),
            }),
            device({ key: `rog`, label: `rog`, hostId: `rog`, facts: WINDOWS, sandboxes: CONTAINERS, report: report({ os: `win32` }) }),
        ],
        undefined,
        NOW,
    );

test(`folds a Windows install and its distro into one machine, Windows first, with each container once`, () => {
    const [machine, ...rest] = pc();
    expect(rest).toEqual([]);
    expect(machine).toMatchObject({ key: `rog`, label: `rog` });
    expect(machine?.environments.map((environment) => environment.device.key)).toEqual([`rog`, `rog-wsl`]);
    // Both doors list the same engine's container; the folder and ports came from the distro's report.
    expect(machine?.groups.map((group) => group.sandboxId)).toEqual([`work-abc`]);
    expect(machine?.groups[0]?.folder?.localDir).toBe(`/home/ada/work`);
    expect(machine?.groups[0]?.ports).toHaveLength(1);
});

test(`sends container verbs through the first open door and file-sync verbs through the folder's own`, () => {
    const machine = pc()[0]!;
    expect(managerOf(machine)?.device.key).toBe(`rog`);
    expect(folderOwner(machine, machine.groups[0]!)?.device.key).toBe(`rog-wsl`);
    // A door that is shut is not the one to send through, whichever side it is on.
    const asleep = machineRows(
        [
            device({ key: `rog-wsl`, hostId: `rog-wsl`, facts: ARCH, report: report({ os: `linux`, wsl: { distro: `Arch` } }) }),
            device({ key: `rog`, hostId: `rog`, online: false, facts: WINDOWS, gap: `offline`, report: undefined }),
        ],
        undefined,
        NOW,
    );
    expect(managerOf(asleep[0]!)?.device.key).toBe(`rog-wsl`);
});

// A PC whose Windows side and second distro are asleep: hub liveness resets on a daemon restart, so those sides hold
// no facts, no report and no hostname — the whole of what once joined them — and the board drew one computer as
// three. The card each door hangs off is what folds them, and the door id is what names them.
test(`folds a card's sleeping sides onto one computer and names each by its door`, () => {
    const omen = `radarsu-omen`;
    const [machine, ...rest] = machineRows(
        [
            device({
                key: `${omen}::wsl:archlinux`,
                label: `${omen}::wsl:archlinux`,
                hostId: `${omen}::wsl:archlinux`,
                platform: `linux`,
                facts: { ...ARCH, hostname: omen, wsl: { distro: `archlinux` } },
                report: report({ os: `linux`, wsl: { distro: `archlinux` } }),
            }),
            device({ key: omen, label: omen, hostId: omen, platform: `windows`, online: false, gap: `offline`, report: undefined }),
            device({
                key: `${omen}::wsl:Ubuntu-22.04`,
                label: `${omen}::wsl:Ubuntu-22.04`,
                hostId: `${omen}::wsl:Ubuntu-22.04`,
                platform: `linux`,
                online: false,
                gap: `offline`,
                report: undefined,
            }),
        ],
        undefined,
        NOW,
    );
    expect(rest).toEqual([]);
    expect(machine).toMatchObject({ key: omen, label: omen });
    const body = boardBody(machine!, ``, undefined, NOW);
    expect(body.environments.map((environment) => environment.label)).toEqual([`Windows`, `Arch Linux on WSL`, `Ubuntu-22.04 on WSL`]);
    // One verdict for the PC, instead of three cards reading offline, live, offline: it is up, through a distro alone.
    expect(machineState(machine!, NOW)).toEqual({ word: `needs attention`, variant: `warning` });
});

// The board's tile verdict and the page's own, whose "does it answer" is the same `machinePresence` the capability card
// reads: a PC whose distro sleeps beside a live Windows is a PC you can use, and one answering only
// through its distro is partly connected on both (2026-10-13: the card said offline, the board live, for one PC).
test(`calls a PC live while its Windows side answers, partly connected on a distro alone, and offline only when none does`, () => {
    const pcWith = (windows: boolean, distro: boolean) =>
        machineRows(
            [
                device({
                    key: `rog-wsl`,
                    hostId: `rog::wsl:Arch`,
                    card: `rog`,
                    online: distro,
                    facts: ARCH,
                    ...(distro ? { report: report({ os: `linux`, wsl: { distro: `Arch` } }) } : { gap: `offline`, report: undefined }),
                }),
                device({
                    key: `rog`,
                    hostId: `rog`,
                    card: `rog`,
                    online: windows,
                    facts: WINDOWS,
                    ...(windows ? { report: report() } : { gap: `offline`, report: undefined }),
                }),
            ],
            undefined,
            NOW,
        )[0]!;
    const answers = { word: `live`, tone: `success`, returning: false } as const;
    expect(machineVerdict(pcWith(true, false), NOW)).toEqual({ status: `live`, word: `live`, variant: `success`, presence: answers });
    expect(machineVerdict(pcWith(false, true), NOW)).toMatchObject({ status: `attention` });
    // The page's masthead says the same of both, where a sleeping distro used to turn a live PC's to offline.
    expect(machineState(pcWith(true, false), NOW)).toEqual({ word: `live`, variant: `success` });
    expect(machineState(pcWith(false, true), NOW)).toEqual({ word: `needs attention`, variant: `warning` });
    const asleep = card(deviceRow(device({ online: false, gap: `offline`, report: undefined }), undefined));
    const gone = { word: `offline`, tone: `neutral`, returning: false } as const;
    expect(machineVerdict(asleep, NOW)).toEqual({ status: `offline`, word: `offline`, variant: `neutral`, presence: gone });
    expect(machineState(asleep, NOW)).toEqual({ word: `offline`, variant: `neutral` });
    // One side on its way back is the word worth reading on a machine nothing else on answers.
    const returning = card(deviceRow(device({ online: false, gap: `offline`, lastSeen: NOW - 5_000, report: undefined }), undefined));
    expect(machineVerdict(returning, NOW).word).toBe(`reconnecting`);
    expect(machineState(returning, NOW)).toEqual({ word: `reconnecting`, variant: `neutral` });
    expect(machineVerdict(returning, NOW).presence).toEqual({ word: `reconnecting`, tone: `neutral`, returning: true });
    // A machine that wants a hand still answers: its dot says so, and the corner's words say the rest.
    expect(machineVerdict(pcWith(false, true), NOW).presence).toEqual(answers);
});

test(`keeps a side that answers and wants a hand on the page's masthead`, () => {
    const halted = report({ agent: { running: false, installed: `1.183.0` } });
    expect(machineState(card(deviceRow(device({ report: halted }), undefined)), NOW)).toEqual({ word: `needs attention`, variant: `warning` });
});

// what a card says without being expanded

const PAIRED: Held = {
    pairings: [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching` }],
    ports: [{ port: 8788, host: `127.0.0.1`, sandboxId: `work-abc`, state: `mirrored`, command: `node vite.js` }],
    sandboxes: [{ slug: `work-abc`, container: `sandbox-work-abc`, name: `intentic-dev`, running: true, image: `img:1` }],
};

// A machine whose card grants sandbox management and nothing else lists its containers and refuses to describe
// itself. Grouping off the report dropped those rows entirely, which is what left a freshly added sandbox reading a
// terminal command for the one rebuild it always needs.
test(`draws the containers of a machine that would not describe itself`, () => {
    const locked = deviceRow(device({ gap: `scope-off`, report: undefined, sandboxes: PAIRED.sandboxes }), undefined);
    expect(locked.groups.map((group) => group.sandbox?.slug)).toEqual([`work-abc`]);
    // No report, so nothing under the row: its folder and its ports are exactly what the shut switch withholds.
    expect(locked.groups[0]?.folder).toBeUndefined();
    expect(locked.groups[0]?.ports).toEqual([]);
});

test(`marks the sandbox serving this page, and only when both slugs are known`, () => {
    const mine = boardBody(card(row({}, PAIRED)), ``, `work-abc`, NOW).self;
    expect(mine?.title).toBe(`intentic-dev`);
    expect(mine?.facts).toContain(`1 port`);
    // Two unknowns must not compare equal: a pairing with no container on an unknown-URL sandbox is not "you".
    const bare: Partial<Report> = { pairings: PAIRED.pairings };
    expect(boardBody(card(row({}, bare)), ``, undefined, NOW).self).toBeUndefined();
});

test(`finds a machine by a port number, by its sandbox, and by its folder`, () => {
    const entry = card(row({}, PAIRED));
    expect(rowMatches(entry, `8788`)).toBe(true);
    expect(rowMatches(entry, `intentic-dev`)).toBe(true);
    expect(rowMatches(entry, `/home/ada`)).toBe(true);
    expect(rowMatches(entry, `nothing-here`)).toBe(false);
});

// what removing a sandbox from a machine would actually take

// A machine holding one container it runs and one sandbox it only keeps the files of — the shape this page is read
// on most, and the one whose second row used to carry no verb at all.
const MIXED: Held = {
    pairings: [
        { sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching` },
        { sandboxId: `elsewhere`, mode: `sync`, localDir: `/home/ada/elsewhere`, mutagenStatus: `watching` },
    ],
    sandboxes: [{ slug: `work-abc`, container: `sandbox-work-abc`, name: `intentic-dev`, running: true, image: `img:1` }],
};

const bothKinds = () => card(row({}, MIXED));

// STOPPING OR REMOVING THE SANDBOX SERVING THE PAGE TAKES THE PAGE DOWN, and with it the loop working through the rest
// of the batch. It keeps its own row's menu, which warns about exactly that; it is the batch it cannot join.
test(`keeps the sandbox you are using out of a batch, and everything else in`, () => {
    expect(batchable(bothKinds(), `work-abc`).map((group) => group.sandboxId)).toEqual([`elsewhere`]);
    expect(batchable(bothKinds(), undefined).map((group) => group.sandboxId)).toEqual([`work-abc`, `elsewhere`]);
});

// One running container, one stopped, one this machine only syncs: the selection the bar is read over most.
const THREE: Held = {
    pairings: [
        { sandboxId: `up`, mode: `sync`, localDir: `/home/ada/up`, mutagenStatus: `watching` },
        { sandboxId: `elsewhere`, mode: `sync`, localDir: `/home/ada/elsewhere`, mutagenStatus: `watching` },
    ],
    sandboxes: [
        { slug: `up`, container: `sandbox-up`, running: true, image: `img:1` },
        { slug: `down`, container: `sandbox-down`, running: false, image: `img:1` },
    ],
};
const three = () => card(row({}, THREE));

// The bar offers what the ticked rows can take, each with exactly the rows it would act on, and nothing else.
test(`offers only the verbs a selection can take, each over the rows it applies to`, () => {
    const machine = three();
    const offered = batchActions(machine, machine.groups).map((action) => [action.verb, action.groups.map((group) => group.sandboxId)]);
    expect(offered).toEqual([
        [`start`, [`down`]],
        [`stop`, [`up`]],
        [`restart`, [`up`]],
        [`update`, [`up`, `down`]],
        [`remove`, [`up`, `elsewhere`, `down`]],
    ]);
    const filesOnly = machine.groups.filter((group) => group.sandboxId === `elsewhere`);
    expect(batchActions(machine, filesOnly).map((action) => action.verb)).toEqual([`remove`]);
});

// No door, no verb: an asleep machine's rows can be read and not acted on, so a selection over them offers nothing.
test(`offers no batch verb on a machine that cannot be reached`, () => {
    const asleep = card(deviceRow(device({ online: false, gap: `offline`, report: report(THREE), sandboxes: THREE.sandboxes }), undefined));
    expect(batchActions(asleep, asleep.groups)).toEqual([]);
    expect(batchable(asleep, undefined)).toEqual([]);
});

// the machine-wide switches

const twoPairings = (overrides: { paused?: boolean; mirroring?: `on` | `off` } = {}): Partial<Report> => ({
    pairings: [
        { sandboxId: `a`, mode: `sync`, localDir: `/w/a`, ...overrides },
        { sandboxId: `b`, mode: `sync`, localDir: `/w/b`, ...overrides },
    ],
});

test(`points each switch whichever way the machine currently says`, () => {
    const on = deviceSwitches(row({}, twoPairings()));
    expect(on.map((half) => [half.kind, half.off, half.total, half.actions.map((action) => action.command)])).toEqual([
        [`sync`, 0, 2, [`sync-pause`]],
        [`mirror`, 0, 2, [`mirror-off`]],
    ]);
    const off = deviceSwitches(row({}, twoPairings({ paused: true, mirroring: `off` })));
    expect(off.map((half) => [half.off, half.actions.map((action) => action.command)])).toEqual([
        [2, [`sync-resume`]],
        [2, [`mirror-on`]],
    ]);
    const half = twoPairings();
    const mixed = deviceSwitches(row({}, { pairings: [{ ...half.pairings![0]!, paused: true }, half.pairings![1]!] }));
    expect(mixed[0]).toMatchObject({ kind: `sync`, off: 1, total: 2, actions: [{ command: `sync-resume` }, { command: `sync-pause` }] });
});

// what a machine wants from the reader

// `canPair` is the reader's own standing (maintainer and up, by default here): the daemon refuses a mint from anyone
// below maintainer, so it decides whether a machine that isn't answering is offered a fresh pairing at all. Which tiers
// hold it is the page's decision, pinned in SandboxDevices.test.ts.
const concernsOf = (overrides: Partial<Device>, canPair: boolean) => {
    const entry = row(overrides);
    return deviceAttention(entry, { block: manageBlock(entry.device, undefined), readAt: NOW, canPair });
};

test(`offers a machine that stopped answering a fresh pairing, since nothing else here can reach it`, () => {
    const concerns = concernsOf({ online: false, report: undefined, gap: `offline` }, true);
    const gap = concerns.find((concern) => concern.key === `gap`);
    // The errand alone: `offline` is the badge's word, and this strip repeating it is what made one silence
    // read as four separate problems.
    expect(gap?.text).toBe(`It reconnects by itself when it wakes.`);
    expect(gap?.hint).toEqual({ title: `Not answering`, note: `Asleep, offline or stopped` });
    // The cheaper of the two, for a machine that is awake with only its loop down.
    expect(gap?.command).toBe(`intentic-machine run`);
    expect(gap?.fix).toMatchObject({ kind: `connect`, label: `Reconnect` });
});

test(`keeps the sentence and drops the pairing for a reader the daemon would refuse`, () => {
    const concerns = concernsOf({ online: false, report: undefined, gap: `offline` }, false);
    const gap = concerns.find((concern) => concern.key === `gap`);
    expect(gap?.command).toBe(`intentic-machine run`);
    expect(gap?.fix).toBeUndefined();
});

// the machine worth offering to connect
// What the screens that print a command need to know: a machine is already talking to this sandbox, and one card
// away from being able to run that command for the reader.

// A sync pairing keys this sandbox the way the agent does, by the flattened host, not by docker's shorter slug.
const pairedTo = (sandboxId: string, mode: `sync` | `mirror` = `sync`): Report =>
    report({ pairings: [{ sandboxId, mode, localDir: `/home/ada/work` }] });

test(`names the machine holding this sandbox's sync pairing`, () => {
    const syncing = device({ hostId: undefined, online: undefined, report: pairedTo(`sandbox-82789f4106b4-fra`) });
    expect(deviceSyncingSandbox([syncing], `sandbox-82789f4106b4`)?.label).toBe(`rog`);
    // Exactly, too: a pairing that already matches docker's spelling is the same machine.
    expect(deviceSyncingSandbox([device({ hostId: undefined, report: pairedTo(`work-abc`) })], `work-abc`)?.label).toBe(`rog`);
});

test(`names nobody when the pairing belongs to a different sandbox`, () => {
    const other = device({ hostId: undefined, report: pairedTo(`sandbox-999999999999-fra`) });
    expect(deviceSyncingSandbox([other], `sandbox-82789f4106b4`)).toBeUndefined();
    // A prefix that isn't a whole label is a different sandbox, not this one.
    expect(deviceSyncingSandbox([device({ hostId: undefined, report: pairedTo(`work-abcdef`) })], `work-abc`)).toBeUndefined();
});

// the two addresses

test(`names no machine for a missing, empty or repeated param`, () => {
    expect(selectedKey(`rog`)).toBe(`rog`);
    expect(selectedKey(undefined)).toBeUndefined();
    expect(selectedKey(``)).toBeUndefined();
    expect(selectedKey(null)).toBeUndefined();
    // `?device=a&device=b` names no single machine, so it selects none rather than the first.
    expect(selectedKey([`a`, `b`])).toBeUndefined();
});

// the account's names

// rog as it was found (2026-10-08): its Windows side paired with sandboxes hosted elsewhere and with ones since deleted,
// each folder named after the sandbox's name at setup ("workspace"), and one container of its own.
const ACCOUNT = [
    { name: `horus`, daemonUrl: `https://sandbox-1ea6479e2362.sbx.intentic.dev` },
    { name: `phaser`, daemonUrl: `https://sandbox-574ea8038415.sbx.intentic.dev` },
    { name: `registry-gate`, daemonUrl: `https://sandbox-40ebeea77f90.radarsu.com` },
];
const rog = (): Device =>
    device({
        report: report({
            pairings: [
                { sandboxId: `sandbox-574ea8038415-sbx-intentic-dev`, mode: `sync`, localDir: `C:\\Users\\radar\\intentic\\workspace-574ea8038415` },
                {
                    sandboxId: `sandbox-19e65c187fa6-sbx-intentic-dev`,
                    mode: `sync`,
                    localDir: `C:\\Users\\radar\\intentic\\workspace-2-19e65c187fa6`,
                },
            ],
        }),
        sandboxes: [{ slug: `sandbox-40ebeea77f90`, container: `intentic-sandbox-sandbox-40ebeea77f90`, running: true, image: `sandbox` }],
    });

test(`says a pairing is not on the account only once the account has been read, and never of a container`, () => {
    const groups = machineRows(withSandboxNames([rog()], ACCOUNT), undefined, NOW)[0]!.groups;
    expect(groups.map((group) => notOnAccount(group, ACCOUNT))).toEqual([false, true, false]);
    expect(groups.map((group) => notOnAccount(group, []))).toEqual([false, false, false]);
    // A container the account cannot see is not a pairing to drop: removing it there would remove the sandbox.
    const stranger = machineRows([rog()], undefined, NOW)[0]!.groups[2]!;
    expect(notOnAccount(stranger, [{ daemonUrl: `https://sandbox-aaaaaaaaaaaa.sbx.intentic.dev` }])).toBe(false);
});
