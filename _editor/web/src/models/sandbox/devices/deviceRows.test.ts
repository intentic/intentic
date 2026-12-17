import { listedDevice } from "../../../testing/listedDevice";
import { AGENT_STALL_AFTER_MS, type Device } from "@intentic/sandbox-contract/schemas/devices";
import type { HostPowerFinding } from "@intentic/sandbox-contract/schemas/host-power";
import { deviceAttention } from "./deviceAttention";
import {
    batchable,
    batchActions,
    batchEligible,
    boardBody,
    type DeviceRow,
    deviceRow,
    deviceNotListing,
    deviceState,
    deviceSwitches,
    deviceSyncingSandbox,
    deviceTone,
    fleetCounts,
    folderOwner,
    isSelf,
    machineCapacity,
    machineHardware,
    machineMark,
    machineRow,
    machineRows,
    machineSpecs,
    machineState,
    machineVerdict,
    managerOf,
    notOnAccount,
    ownMachineFirst,
    removableHere,
    rowMatches,
    rowRemoval,
    showFilter,
    withSandboxNames,
} from "./deviceRows";
import { boardRoute, deviceRoute, selectedKey } from "./deviceLinks";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { manageBlock } from "./deviceFacts";
import { isUntitled, runnerLine } from "@intentic/ui";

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
const row = (overrides: Partial<Device> = {}, held: Held = {}, latest?: string) => {
    const { sandboxes, ...reported } = held;
    return deviceRow(device({ report: report(reported), ...(sandboxes === undefined ? {} : { sandboxes }), ...overrides }), latest);
};

// The board and its tally read machines; a lone device is a machine of one environment, keyed as itself.
const card = (entry: DeviceRow) => machineRow([entry], entry.device);

// which machine reads as live

test(`calls a reachable, freshly-reported machine live`, () => {
    expect(deviceState(device(), NOW)).toBe(`live`);
    expect(deviceTone(device(), NOW)).toBe(`success`);
});

test(`calls a machine that has not reported in a minute gone quiet`, () => {
    const quiet = device({ report: report({ capturedAt: NOW - 61_000 }) });
    expect(deviceState(quiet, NOW)).toBe(`gone quiet`);
    expect(deviceTone(quiet, NOW)).toBe(`warning`);
});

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

test(`calls a live process with a dead loop the same errand as a stopped one`, () => {
    const stalled = device({ report: report({ agent: { running: true, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 1_000 } }) });
    expect(deviceState(stalled, NOW)).toBe(`needs attention`);
    expect(deviceTone(stalled, NOW)).toBe(`warning`);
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

// Both stamps are the machine's own, so the loop is judged on the machine's clock: an old reading of a healthy loop
// is old, not dead, and says so once ("gone quiet") rather than twice.
test(`does not read an old reading of a ticking loop as a dead one`, () => {
    const old = report({ capturedAt: NOW - 19 * 60_000, agent: { running: true, lastTickAt: NOW - 19 * 60_000 - 3_000 } });
    expect(deviceRow(device({ report: old }), undefined).agent?.stalled).toBe(false);
    expect(deviceState(device({ report: old }), NOW)).toBe(`gone quiet`);
});

test(`keeps an asleep machine neutral: offline is a state, not a fault`, () => {
    const asleep = device({ gap: `offline`, online: false, report: undefined });
    expect(deviceState(asleep, NOW)).toBe(`offline`);
    expect(deviceTone(asleep, NOW)).toBe(`neutral`);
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

// Four computers, so four cards: a device's door id names the card it hangs off, and two doors naming one card are
// one machine however little either has said (machinesOf).
test(`puts the machines worth reading first, and breaks ties by name`, () => {
    const rows = machineRows(
        [
            device({ key: `zed`, label: `zed`, hostId: `zed`, gap: `offline`, online: false, report: undefined }),
            device({ key: `beta`, label: `beta`, hostId: `beta` }),
            device({ key: `alpha`, label: `alpha`, hostId: `alpha` }),
            device({ key: `dead`, label: `dead`, hostId: `dead`, report: report({ agent: { running: false } }) }),
        ],
        undefined,
        NOW,
    );
    expect(rows.map((entry) => entry.label)).toEqual([`alpha`, `beta`, `dead`, `zed`]);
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

test(`draws a many-sided machine's environments as lines of their own, and names the side a warning is about`, () => {
    const body = boardBody(pc()[0]!, ``, `work-abc`, NOW);
    expect(body.doors).toEqual([]);
    // The vendor drops out of a Windows label: the Windows mark beside it already says whose it is.
    expect(body.environments.map((environment) => environment.label)).toEqual([`Windows 11 Home`, `Arch Linux on WSL`]);
    expect(body.environments.map((environment) => environment.state)).toEqual([`live`, `live`]);
    // Either door onto the container serving this page marks the machine as the one in use.
    expect(body.self?.title).toBe(`work`);
    const stopped = machineRows(
        [
            device({
                key: `rog-wsl`,
                hostId: `rog-wsl`,
                facts: ARCH,
                report: report({ os: `linux`, wsl: { distro: `Arch` }, agent: { running: false } }),
            }),
            device({ key: `rog`, hostId: `rog`, facts: WINDOWS, report: report({ os: `win32` }) }),
        ],
        undefined,
        NOW,
    );
    expect(boardBody(stopped[0]!, ``, undefined, NOW).warnings).toEqual([{ about: `Arch Linux on WSL`, text: `agent stopped` }]);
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
    // One verdict for the PC, instead of three cards reading offline, live, offline.
    expect(machineState(machine!, NOW)).toEqual({ word: `offline`, variant: `neutral` });
});

// The masthead's own line. It used to list the environment names, which are the section directly under it, so a
// two-sided PC named both of its sides twice before the reader reached either row.
test(`gives the whole PC one verdict, worst side first`, () => {
    expect(machineState(pc()[0]!, NOW)).toEqual({ word: `live`, variant: `success` });
    const halfAsleep = machineRows(
        [
            device({ key: `rog-wsl`, hostId: `rog-wsl`, facts: ARCH, report: report({ os: `linux`, wsl: { distro: `Arch` } }) }),
            device({ key: `rog`, hostId: `rog`, online: false, facts: WINDOWS, gap: `offline`, report: undefined }),
        ],
        undefined,
        NOW,
    );
    expect(machineState(halfAsleep[0]!, NOW)).toEqual({ word: `offline`, variant: `neutral` });
});

// Every environment of a PC reports the same hardware, so the masthead reads it once; the hostname joins only
// where it is not already the name above it.
test(`reads the machine's hardware once, from whichever side described itself`, () => {
    expect(machineHardware(pc()[0]!)).toBe(`x64`);
    const named = machineRows([device({ key: `box`, label: `box`, facts: ARCH, report: report({ hostname: `rog` }) })], undefined, NOW);
    expect(machineHardware(named[0]!)).toBe(`x64 · rog`);
    expect(machineHardware(machineRow([], { key: `bare`, label: `bare` }))).toBe(``);
});

// The board's tile verdict, which is not the page's, and whose "does it answer" is the same `machinePresence` the
// capability card reads: a PC whose distro sleeps beside a live Windows is a PC you can use, and one answering only
// through its distro is partly connected on both (2026-10-13: the card said offline, the board live, for one PC).
test(`calls a PC live while its Windows side answers, partly connected on a distro alone, and offline only when none does`, () => {
    const pcWith = (windows: boolean, distro: boolean) =>
        machineRows(
            [
                device({ key: `rog-wsl`, hostId: `rog::wsl:Arch`, card: `rog`, online: distro, facts: ARCH, ...(distro ? { report: report({ os: `linux`, wsl: { distro: `Arch` } }) } : { gap: `offline`, report: undefined }) }),
                device({ key: `rog`, hostId: `rog`, card: `rog`, online: windows, facts: WINDOWS, ...(windows ? { report: report() } : { gap: `offline`, report: undefined }) }),
            ],
            undefined,
            NOW,
        )[0]!;
    const answers = { word: `live`, tone: `success`, returning: false } as const;
    expect(machineVerdict(pcWith(true, false), NOW)).toEqual({ status: `live`, word: `live`, variant: `success`, presence: answers });
    expect(machineVerdict(pcWith(false, true), NOW)).toMatchObject({ status: `attention` });
    const asleep = card(deviceRow(device({ online: false, gap: `offline`, report: undefined }), undefined));
    const gone = { word: `offline`, tone: `neutral`, returning: false } as const;
    expect(machineVerdict(asleep, NOW)).toEqual({ status: `offline`, word: `offline`, variant: `neutral`, presence: gone });
    // One side on its way back is the word worth reading on a machine nothing else on answers.
    const returning = card(deviceRow(device({ online: false, gap: `offline`, lastSeen: NOW - 5_000, report: undefined }), undefined));
    expect(machineVerdict(returning, NOW).word).toBe(`reconnecting`);
    expect(machineVerdict(returning, NOW).presence).toEqual({ word: `reconnecting`, tone: `neutral`, returning: true });
    // A machine that wants a hand still answers: its dot says so, and the corner's words say the rest.
    expect(machineVerdict(pcWith(false, true), NOW).presence).toEqual(answers);
});

test(`asks for attention for the machine's own trouble and for any sandbox's`, () => {
    expect(machineVerdict(card(row({}, { agent: { running: false } })), NOW).status).toBe(`attention`);
    expect(machineVerdict(card(row({}, PAIRED)), NOW).status).toBe(`live`);
    const conflicted = card(row({}, { ...PAIRED, pairings: [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/w`, mutagenStatus: `watching`, conflicts: 2 }] }));
    expect(machineVerdict(conflicted, NOW).status).toBe(`attention`);
    // A warning read before the machine slept is not a verdict on a machine nothing answers on.
    const stale = card(row({ online: false, gap: `offline` }, { agent: { running: false } }));
    expect(machineVerdict(stale, NOW).status).toBe(`offline`);
});

test(`counts the fleet by verdict, so the board is read before a tile is`, () => {
    const live = card(row());
    const asleep = card(deviceRow(device({ key: `b`, label: `b`, online: false, gap: `offline`, report: undefined }), undefined));
    const stuck = card(row({ key: `c`, label: `c` }, { agent: { running: false } }));
    expect(fleetCounts([live, asleep, stuck, live], NOW)).toEqual({ live: 2, attention: 1, offline: 1 });
});

test(`states the engine's size and the OS a lone machine runs, and leaves out what it never said`, () => {
    const sized = card(row({ facts: { ...ARCH, wsl: undefined, engine: { memoryBytes: 16 * 1024 ** 3, cpus: 8 } } }));
    expect(machineCapacity(sized)).toBe(`16 GiB · 8 cores`);
    expect(machineSpecs(sized)).toEqual([`Arch Linux`, `x64`, `16 GiB · 8 cores`]);
    // A many-sided PC names its sides in chips of their own, so its line is the hardware alone.
    expect(machineSpecs(pc()[0]!)).toEqual([`x64`]);
    expect(machineSpecs(card(row({ facts: undefined })))).toEqual([]);
});

test(`marks each side by the OS it runs, and the PC by the side that owns its screen`, () => {
    const machine = pc()[0]!;
    expect(machineMark(machine).icon).toBe(`windows`);
    expect(boardBody(machine, ``, undefined, NOW).environments.map((environment) => environment.mark.icon)).toEqual([`windows`, `archlinux`]);
});

test(`finds a many-sided machine by either of its doors`, () => {
    const machine = pc()[0]!;
    expect(rowMatches(machine, `rog-wsl`)).toBe(true);
    expect(rowMatches(machine, `arch`)).toBe(true);
    expect(rowMatches(machine, `8788`)).toBe(true);
});

// what a card says without being expanded

const PAIRED: Held = {
    pairings: [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching` }],
    ports: [{ port: 8788, host: `127.0.0.1`, sandboxId: `work-abc`, state: `mirrored`, command: `node vite.js` }],
    sandboxes: [{ slug: `work-abc`, container: `sandbox-work-abc`, name: `intentic-dev`, running: true, image: `img:1` }],
};

// Names a sandbox with nothing but a folder, so a card can be given any number of them.
const folders = (...ids: string[]): Held => ({
    pairings: ids.map((id) => ({ sandboxId: id, mode: `sync` as const, localDir: `/w/${id}` })),
});

test(`says how the sandbox reaches the machine, and which build its agent serves`, () => {
    const body = boardBody(card(row({ sync: { machine: `rog`, mode: `sync`, seenAt: NOW }, agentVersion: `1.2.0` }, PAIRED)), ``, undefined, NOW);
    expect(body.doors).toEqual([`desktop sync`, `commands`, `agent 1.2.0`]);
});

test(`lists no sandbox until the filter is set, then names the ones it matched`, () => {
    const held: Held = { ...folders(`a`, `b`, `c`, `d`), ports: [{ port: 8788, host: `127.0.0.1`, sandboxId: `d`, state: `mirrored` }] };
    expect(boardBody(card(row({}, held)), ``, undefined, NOW).matches).toEqual([]);
    expect(boardBody(card(row({}, held)), `8788`, undefined, NOW).matches).toEqual([`d`]);
});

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

test(`puts what is wrong with a sandbox in the machine's band, under the sandbox's name`, () => {
    expect(boardBody(card(row({}, { ...PAIRED, agent: { running: false } })), ``, undefined, NOW).warnings).toEqual([{ about: undefined, text: `agent stopped` }]);
    const conflicted: Held = { ...PAIRED, pairings: [{ ...PAIRED.pairings![0]!, conflicts: 2 }] };
    expect(boardBody(card(row({}, conflicted)), ``, undefined, NOW).warnings).toEqual([{ about: `intentic-dev`, text: `2 conflicts` }]);
});

test(`gives every amber side a line in the band, so no amber dot is left without a reason`, () => {
    // A switch that is off and an agent that never reported were amber with nothing said.
    expect(boardBody(card(row({ gap: `scope-off`, report: undefined })), ``, undefined, NOW).warnings).toEqual([{ about: undefined, text: `"Run commands" is off` }]);
    expect(boardBody(card(row({ gap: `unreported`, report: undefined })), ``, undefined, NOW).warnings).toEqual([{ about: undefined, text: `agent never reported` }]);
    // A report gone stale, named on the side it is about.
    const stale = report({ os: `linux`, wsl: { distro: `Arch` }, capturedAt: NOW - 120_000 });
    const quiet = machineRows(
        [device({ key: `rog-wsl`, hostId: `rog-wsl`, facts: ARCH, report: stale }), device({ key: `rog`, hostId: `rog`, facts: WINDOWS, report: report({ os: `win32` }) })],
        undefined,
        NOW,
    )[0]!;
    expect(boardBody(quiet, ``, undefined, NOW).environments.map((side) => side.tone)).toEqual([`success`, `warning`]);
    expect(boardBody(quiet, ``, undefined, NOW).warnings).toEqual([{ about: `Arch Linux on WSL`, text: `gone quiet` }]);
    // A stopped agent already says why; its stale report is the same errand and is not said again.
    expect(boardBody(card(row({}, { agent: { running: false }, capturedAt: NOW - 120_000 })), ``, undefined, NOW).warnings).toEqual([{ about: undefined, text: `agent stopped` }]);
    // An asleep machine is grey, not amber: nothing to explain.
    expect(boardBody(card(row({ online: false, gap: `offline`, report: undefined })), ``, undefined, NOW).warnings).toEqual([]);
});

test(`marks the sandbox serving this page, and only when both slugs are known`, () => {
    const mine = boardBody(card(row({}, PAIRED)), ``, `work-abc`, NOW).self;
    expect(mine?.title).toBe(`intentic-dev`);
    expect(mine?.facts).toContain(`1 port`);
    // Two unknowns must not compare equal: a pairing with no container on an unknown-URL sandbox is not "you".
    const bare: Partial<Report> = { pairings: PAIRED.pairings };
    expect(boardBody(card(row({}, bare)), ``, undefined, NOW).self).toBeUndefined();
});

test(`lifts the machine this sandbox runs on to the front of the board, and leaves the rest in their order`, () => {
    const other = (key: string) => card(row({ key, label: key, hostId: `host-${key}` }));
    const board = [other(`ann`), other(`bob`), card(row({ key: `zed`, label: `zed`, hostId: `host-zed` }, PAIRED))];
    expect(ownMachineFirst(board, `work-abc`).map((machine) => machine.label)).toEqual([`zed`, `ann`, `bob`]);
    // Not knowing which sandbox this is moves nothing.
    expect(ownMachineFirst(board, undefined).map((machine) => machine.label)).toEqual([`ann`, `bob`, `zed`]);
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
const groupOf = (id: string) => bothKinds().groups.find((group) => group.sandboxId === id)!;

test(`tells the two halves of a removal apart, so the confirmation can name each`, () => {
    expect(rowRemoval(bothKinds(), groupOf(`work-abc`))).toEqual({ container: true, pairing: true });
    // A sandbox running somewhere else: this machine holds its files and nothing to stop.
    expect(rowRemoval(bothKinds(), groupOf(`elsewhere`))).toEqual({ container: false, pairing: true });
    expect(removableHere(bothKinds(), groupOf(`elsewhere`))).toBe(true);
});

// The row that used to be a dead end: a container-less pairing is exactly what a machine accumulates, and the page
// offered no verb for it because every verb it had was a container's.
test(`gives a sandbox with no container here something to press`, () => {
    const containerless = card(row({}, { pairings: MIXED.pairings }));
    expect(containerless.groups.every((group) => removableHere(containerless, group))).toBe(true);
    // A machine that only listed containers has no enrollment to end, and its rows say so.
    const listed = card(row({ report: undefined, gap: `scope-off` }, {}));
    expect(listed.groups.map((group) => removableHere(listed, group))).toEqual([]);
});

// A reachable door is the whole of what a verb needs; an asleep machine draws none, rather than one that fails.
test(`offers nothing on a machine that cannot be reached`, () => {
    const asleep = card(deviceRow(device({ online: false, gap: `offline`, report: report(MIXED), sandboxes: MIXED.sandboxes }), undefined));
    expect(asleep.groups.map((group) => removableHere(asleep, group))).toEqual([false, false]);
});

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

// A verb applies to a row where the row's own menu would offer it: power by state, update to any container, and
// removal to anything this machine holds — including the row whose container lives somewhere else.
test(`states which rows each batch verb can act on`, () => {
    const machine = three();
    const verbsOf = (id: string) =>
        ([`start`, `stop`, `restart`, `update`, `remove`] as const).filter((verb) =>
            batchEligible(machine, machine.groups.find((group) => group.sandboxId === id)!, verb),
        );
    expect(verbsOf(`up`)).toEqual([`stop`, `restart`, `update`, `remove`]);
    expect(verbsOf(`down`)).toEqual([`start`, `update`, `remove`]);
    expect(verbsOf(`elsewhere`)).toEqual([`remove`]);
});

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

test(`offers no filter over a board small enough to read`, () => {
    expect(showFilter([card(row())])).toBe(false);
    expect(showFilter([card(row()), card(row()), card(row())])).toBe(true);
    // Or over one machine holding more sandboxes than a reader can hold in their head.
    expect(showFilter([card(row({}, folders(`a`, `b`, `c`, `d`)))])).toBe(true);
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
    expect(on.map((half) => [half.label, half.summary, half.actions.map((action) => action.label)])).toEqual([
        [`File syncing`, `On for all 2 sandboxes`, [`Pause all`]],
        [`Port mirroring`, `On for all 2 sandboxes`, [`Turn all off`]],
    ]);
    const off = deviceSwitches(row({}, twoPairings({ paused: true, mirroring: `off` })));
    expect(off.map((half) => [half.summary, half.actions.map((action) => action.label)])).toEqual([
        [`Paused for all 2 sandboxes`, [`Resume all`]],
        [`Off for all 2 sandboxes`, [`Turn all on`]],
    ]);
});

test(`says which pairings disagree and offers both directions`, () => {
    const mixed: Partial<Report> = {
        pairings: [
            { sandboxId: `a`, mode: `sync`, localDir: `/w/a`, paused: true },
            { sandboxId: `b`, mode: `sync`, localDir: `/w/b` },
        ],
    };
    const [sync, mirror] = deviceSwitches(row({}, mixed));
    // One sentence says both the position and how much of the machine it covers.
    expect(sync?.summary).toBe(`Paused for 1 of 2 sandboxes`);
    expect(sync?.actions.map((action) => action.label)).toEqual([`Resume all`, `Pause all`]);
    // The half the pairings agree on stays settled beside it.
    expect(mirror?.summary).toBe(`On for all 2 sandboxes`);
});

test(`drops the machine-wide switches over a single pairing, where a row's own button says it better`, () => {
    expect(deviceSwitches(row({}, PAIRED))).toEqual([]);
});

test(`draws no file-sync switch on a machine that only mirrors ports`, () => {
    const mirrors: Partial<Report> = {
        pairings: [
            { sandboxId: `a`, mode: `mirror` },
            { sandboxId: `b`, mode: `mirror` },
        ],
    };
    expect(deviceSwitches(row({}, mirrors)).map((half) => half.label)).toEqual([`Port mirroring`]);
});

test(`states the halves without offering the switches on a machine it cannot reach`, () => {
    expect(deviceSwitches(row({ online: false }, twoPairings()))).toEqual([]);
});

// what a machine wants from the reader

// Every per-device switch granted, so a case about the agent is not also a case about permissions.
const GRANTED = { sandboxes: `on` };

// `canPair` is the reader's own standing (maintainer and up, by default here): the daemon refuses a mint from anyone
// below maintainer, so it decides whether a machine that isn't answering is offered a fresh pairing at all. Which tiers
// hold it is the page's decision, pinned in SandboxDevices.test.ts.
const concernsOf = (overrides: Partial<Device> = {}, held: Held = {}, latest?: string, scopes?: Record<string, string>, canPair = true) => {
    const entry = row(overrides, held, latest);
    return deviceAttention(entry, { block: manageBlock(entry.device, scopes), readAt: NOW, canPair });
};

test(`says nothing at all about a healthy, fully-permitted machine`, () => {
    expect(concernsOf({}, {}, undefined, GRANTED)).toEqual([]);
});

// The unreachable-links concern is covered further down, against the `links` key and the Forget-them fix it carries.

test(`leads with whether the machine answers, then how old the reading is`, () => {
    // Granted, like every case here that isn't about permissions: an ungranted switch is a third concern of its own.
    const concerns = concernsOf({ gap: `unreported` }, { capturedAt: NOW - 61_000 }, undefined, GRANTED);
    expect(concerns.map((concern) => concern.key)).toEqual([`gap`, `stale`]);
    expect(concerns[0]?.text).toBe(`Its agent hasn't reported yet. Update it.`);
    // The errand is on the page; why it matters is one hover away, so the strip stays one line per want.
    expect(concerns[0]?.hint).toEqual({ title: `Agent too old`, note: `Sync-only: re-run install` });
    expect(concerns[1]?.text).toContain(`Last heard from`);
    expect(concerns[1]?.hint).toEqual({ title: `Snapshot`, note: `Below may be outdated` });
});

// The agent is an object with a home of its own now (deviceAgent.ts), so nothing about its state, its build
// or its two verbs may reappear here: a sentence in this strip and controls further down the page is the
// split that sent people to the machine to type `intentic-machine upgrade`.
test(`says nothing about the agent itself, whatever state it is in`, () => {
    const dead = concernsOf({}, { agent: { running: false, build: `1.1.0`, installed: `1.2.0` } }, `1.3.0`, GRANTED);
    expect(dead).toEqual([]);
    const stale = concernsOf({}, { agent: { running: true, lastTickAt: NOW, build: `1.1.0`, installed: `1.2.0` } }, `1.2.0`, GRANTED);
    expect(stale).toEqual([]);
});

test(`names the switch a connected machine is missing, and where to flip it`, () => {
    const concerns = concernsOf({ platform: `linux` }, {}, undefined, { platform: `linux` });
    const block = concerns.find((concern) => concern.key === `block`);
    expect(block?.text).toContain(`Manage sandboxes on this device`);
    expect(block?.fix).toMatchObject({ kind: `card`, card: `linux`, connection: `host-rog`, label: `Open its permissions` });
});

// A held report means the machine's own words survive a shut door, so the silence is explained by the block
// rather than by a gap; both ways back are named all the same.
test(`names the command, not a card, where the fix is a command on that machine`, () => {
    const concerns = concernsOf({ online: false, platform: `linux` }, {}, undefined, { platform: `linux` });
    const block = concerns.find((concern) => concern.key === `block`);
    expect(block?.command).toBe(`intentic-machine run`);
    expect(block?.fix).toMatchObject({ kind: `connect`, label: `Reconnect` });
});

test(`offers a machine that stopped answering a fresh pairing, since nothing else here can reach it`, () => {
    const concerns = concernsOf({ online: false, report: undefined, gap: `offline` });
    const gap = concerns.find((concern) => concern.key === `gap`);
    // The errand alone: `offline` is the badge's word, and this strip repeating it is what made one silence
    // read as four separate problems.
    expect(gap?.text).toBe(`It reconnects by itself when it wakes.`);
    expect(gap?.hint).toEqual({ title: `Not answering`, note: `Asleep, offline or stopped` });
    // The cheaper of the two, for a machine that is awake with only its loop down.
    expect(gap?.command).toBe(`intentic-machine run`);
    expect(gap?.fix).toMatchObject({ kind: `connect`, label: `Reconnect` });
});

// The flicker this window exists for: unpairing a sandbox, updating an agent and restarting one all end the
// socket this page is read over, and the strip would open a slab of remedies for a machine already dialling back.
test(`says nothing at all while a machine that dropped seconds ago is coming back`, () => {
    expect(concernsOf({ online: false, report: undefined, gap: `offline`, lastSeen: NOW - 3_000 })).toEqual([]);
    // Past the window the machine really is away, and every remedy is offered again.
    const away = concernsOf({ online: false, report: undefined, gap: `offline`, lastSeen: NOW - 60_000 });
    expect(away.map((concern) => concern.key)).toEqual([`gap`]);
    expect(away[0]?.text).toBe(`It reconnects by itself when it wakes.`);
});

test(`keeps the sentence and drops the pairing for a reader the daemon would refuse`, () => {
    const concerns = concernsOf({ online: false, report: undefined, gap: `offline` }, {}, undefined, undefined, false);
    const gap = concerns.find((concern) => concern.key === `gap`);
    expect(gap?.command).toBe(`intentic-machine run`);
    expect(gap?.fix).toBeUndefined();
});

// Desktop sync enrolls a folder, not a device: there is no host capability to re-pair, so re-enrolling one is
// the Add-a-device flow's job, not this sentence's.
test(`offers no pairing to a machine this sandbox reaches only through desktop sync`, () => {
    const concerns = concernsOf({ hostId: undefined, online: undefined, report: undefined, gap: `unreported` });
    expect(concerns.find((concern) => concern.key === `gap`)?.fix).toBeUndefined();
});

// Every other gap is a machine that does answer: its own sentence names the switch or the install that closes
// it, and a second button offering a pairing beside that would point at the wrong errand.
test(`keeps both ways back for the one gap that is silence`, () => {
    const remedies = ([`offline`, `scope-off`, `unreported`] as const).map((gap) => {
        const concern = concernsOf({ gap, report: undefined }).find((entry) => entry.key === `gap`);
        return [gap, concern?.command, concern?.fix?.kind];
    });
    expect(remedies).toEqual([
        [`offline`, `intentic-machine run`, `connect`],
        [`scope-off`, undefined, undefined],
        [`unreported`, undefined, undefined],
    ]);
});

test(`a disabled command scope links to that device's permission form`, () => {
    const concern = concernsOf({ gap: `scope-off`, platform: `linux`, card: `linked-device` }).find((entry) => entry.key === `gap`);
    expect(concern?.fix).toEqual({ kind: `card`, label: `Open device settings`, card: `linux`, connection: `linked-device` });
});

// A machine dialling a sandbox that no longer exists, which its agent will keep doing forever. The counts ride the
// connect-time facts, so they are what the machine itself last said, not what this sandbox can see of its siblings.
const withLinks = (links: NonNullable<Device[`facts`]>[`links`], overrides: Partial<Device> = {}) =>
    concernsOf({ facts: { os: `linux`, arch: `x64`, shell: `/bin/zsh`, home: `/home/ada`, roots: [], links }, ...overrides }, {}, undefined, GRANTED);

test(`raises the links to removed sandboxes, with the drop as a button rather than a command to type`, () => {
    const concerns = withLinks({ total: 5, unreachable: 2, unreachableSince: NOW - 3 * 24 * 60 * 60_000 });
    const links = concerns.find((concern) => concern.key === `links`);
    // Said as what the reader knows, sandboxes they removed, rather than as the agent's links; how long is the hover's,
    // `3d ago`, not a date: the page's own short relative style, which is what `days` buys it.
    expect(links?.text).toBe(`Still linked to 2 removed sandboxes`);
    expect(links?.hint).toEqual({ title: `Removed or moved sandboxes`, note: `The oldest went silent 3d ago` });
    expect(links?.fix).toMatchObject({ kind: `agent`, op: `forget-unreachable`, label: `Unlink them` });
    // The drop travels over the socket like every other verb here, so nothing is left for the reader to go and type.
    expect(links?.command).toBeUndefined();
});

test(`counts one dead link in the singular, and dates it only when the machine said since when`, () => {
    const [links] = withLinks({ total: 3, unreachable: 1 });
    expect(links?.text).toBe(`Still linked to a removed sandbox`);
    expect(links?.hint).toEqual({ title: `Removed or moved sandboxes` });
});

// An agent older than the field says nothing rather than zero, and a machine answering all of its links has nothing to
// close: neither may draw a line, or this strip grows one for every healthy machine.
test(`says nothing about links a machine is holding perfectly well`, () => {
    expect(withLinks({ total: 4, unreachable: 0 })).toEqual([]);
    expect(withLinks(undefined)).toEqual([]);
});

// The button travels over the connection the machine isn't holding; the gap above it is already the sentence that
// explains every silence on the row.
test(`leaves the dead links unsaid on a machine that cannot hear the drop`, () => {
    const concerns = withLinks({ total: 5, unreachable: 2 }, { gap: `offline`, online: false });
    expect(concerns.map((concern) => concern.key)).toEqual([`gap`]);
});

// What the machine's own power settings would do to work booked on it (host-power.ts): rog's, the night its plan slept it
// five hours after the last keypress and froze every sandbox on it until morning.
const SLEEPS: HostPowerFinding = { id: `sleep-idle`, power: `ac`, afterSeconds: 5 * 3600, plans: [`Balanced`], fixable: true, text: `Sleeps after 5 hours.` };
const HIBERNATES: HostPowerFinding = { id: `hibernate-idle`, power: `ac`, afterSeconds: 3 * 3600, fixable: true, text: `Hibernates after 3 hours.` };
const LID: HostPowerFinding = { id: `lid-close`, power: `ac`, action: `sleep`, fixable: true, text: `Closing the lid sleeps it.` };
const STANDBY: HostPowerFinding = { id: `standby-network`, fixable: true, text: `Modern Standby cuts the network.` };
const BATTERY: HostPowerFinding = { id: `battery-sleep`, power: `dc`, afterSeconds: 900, fixable: false, text: `On battery it sleeps after 15 minutes.` };
const UPDATE: HostPowerFinding = { id: `update-restart`, window: { fromHour: 2, toHour: 8 }, fixable: false, text: `Windows Update may restart it.` };
const SUSPEND: HostPowerFinding = { id: `os-sleep`, fixable: false, command: `sudo systemctl mask sleep.target suspend.target`, text: `The OS may suspend it.` };

// Every per-device switch granted and an agent that carries `power-stay-on`, unless a case says otherwise.
const withPower = (findings: HostPowerFinding[], { features = [`power`], ...overrides }: Partial<Device> & { features?: string[] } = {}) =>
    concernsOf(
        {
            facts: { os: `windows`, arch: `x64`, shell: `pwsh`, home: `C:\\Users\\ada`, roots: [], features, power: { at: NOW, utcOffsetMinutes: 60, findings } },
            ...overrides,
        },
        {},
        undefined,
        GRANTED,
    );

test(`names the setting that would sleep a machine through the night, with the agent's own fix as the button`, () => {
    const concerns = withPower([LID, SLEEPS, BATTERY]);
    const power = concerns.find((concern) => concern.key === `power`);
    expect(power).toMatchObject({ tone: `warning`, icon: `moon` });
    // The idle timeout before the lid, which only counts once it is closed.
    expect(power?.text).toBe(`Sleeps after 5h without input on mains power: scheduled work waits until it wakes.`);
    expect(power?.fix).toMatchObject({ kind: `agent`, op: `power-stay-on`, label: `Keep it awake on mains power` });
    expect(power?.command).toBeUndefined();
    // The rest of what the button changes, a hover away; the battery is not among it, since the op leaves it alone.
    expect(power?.hint).toEqual({ title: `Also found`, rows: [{ label: `Lid closed`, value: `sleeps` }] });
});

test(`leads with the shorter of two idle timeouts, and keeps one finding to a sentence with no tip`, () => {
    expect(withPower([SLEEPS, HIBERNATES]).find((concern) => concern.key === `power`)?.text).toMatch(/^Hibernates after 3h /u);
    expect(withPower([SLEEPS]).find((concern) => concern.key === `power`)?.hint).toBeUndefined();
});

// A network cut in standby fails the work rather than holding it back, and that is what the sentence says.
test(`says a network cut in standby stops booked work reaching the network`, () => {
    const [power] = withPower([STANDBY]);
    expect(power?.text).toBe(`Cuts the network in standby: scheduled work runs offline.`);
});

// An agent that reads the settings but does not carry the op: the same change, typed on the machine.
test(`names the command where the machine's agent does not carry the op`, () => {
    const [power] = withPower([SLEEPS], { features: [] });
    expect(power?.fix).toBeUndefined();
    expect(power?.command).toBe(`intentic-machine power stay-on`);
});

// The button travels over the machine's socket, like Unlink them: a machine that cannot hear it has its gap to say.
test(`leaves the power settings unsaid on a machine that cannot hear the fix`, () => {
    expect(withPower([SLEEPS], { gap: `offline`, online: false }).map((concern) => concern.key)).toEqual([`gap`]);
});

// What nothing here changes holds on nearly every laptop and closes with no press: said on the chat card when something
// booked would meet it, not on this strip forever. A suspend with a command to stop it is the one that earns a line.
test(`keeps the strip clear of what no press closes, and names the command that stops a suspend`, () => {
    expect(withPower([BATTERY, UPDATE])).toEqual([]);
    expect(withPower([])).toEqual([]);
    const [suspend] = withPower([SUSPEND], { features: [] });
    expect(suspend).toMatchObject({ key: `power`, tone: `info`, icon: `moon`, command: SUSPEND.command });
    expect(suspend?.text).toBe(`It may suspend itself: scheduled work waits until it wakes.`);
    expect(suspend?.fix).toBeUndefined();
});

test(`orders the power settings after the reading's age and before the links`, () => {
    const facts = {
        os: `windows`,
        arch: `x64`,
        shell: `pwsh`,
        home: `C:\\Users\\ada`,
        roots: [],
        features: [`power`],
        links: { total: 3, unreachable: 1 },
        power: { at: NOW, utcOffsetMinutes: 60, findings: [SLEEPS] },
    };
    const concerns = concernsOf({ facts }, { capturedAt: NOW - 61_000 }, undefined, GRANTED);
    expect(concerns.map((concern) => concern.key)).toEqual([`stale`, `power`, `links`]);
});

test(`explains the gap without a button when there is no card to connect the machine`, () => {
    const concerns = concernsOf({ hostId: undefined, platform: `macos` });
    const block = concerns.find((concern) => concern.key === `block`);
    expect(block?.text).toContain(`Connect it to manage its sandboxes`);
    expect(block?.fix).toBeUndefined();
});

test(`agrees with isSelf about which group is the one you're using`, () => {
    const entry = row({}, PAIRED);
    const [group] = entry.groups;
    expect(group).toMatchObject({ sandboxId: `work-abc` });
    expect(isSelf(entry.device, group!, `work-abc`)).toBe(true);
    expect(isSelf(entry.device, group!, `other`)).toBe(false);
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

// Mirroring is ports only: that machine holds none of this sandbox's files and is not where it runs.
test(`ignores a machine that only mirrors the ports`, () => {
    const mirroring = device({ hostId: undefined, report: pairedTo(`work-abc`, `mirror`) });
    expect(deviceSyncingSandbox([mirroring], `work-abc`)).toBeUndefined();
});

// Already connected: hostRunningSandbox is the question to ask about it, and offering to connect it again says
// nothing true.
test(`ignores a machine that is already a connected device`, () => {
    expect(deviceSyncingSandbox([device({ report: pairedTo(`work-abc`) })], `work-abc`)).toBeUndefined();
});

// Connected, and still no button: the machine did not list, and said why. That is what a command fallback names,
// rather than asking for a connection that exists (2026-10-07).
test(`names the connected machine that did not list its sandboxes, with its reason`, () => {
    const stale = `ic could not list this device's sandboxes: error: unexpected argument '--json' found`;
    const unlisted = device({ key: `rog-win`, label: `rog`, sandboxesUnread: stale });
    expect(deviceNotListing([device({ key: `omen`, label: `omen`, sandboxes: [] }), unlisted])?.sandboxesUnread).toBe(stale);
    // Silence, a listing, or a door that is down says nothing about why.
    expect(deviceNotListing([device({ label: `quiet` })])).toBeUndefined();
    expect(deviceNotListing([device({ sandboxes: [], sandboxesUnread: stale })])).toBeUndefined();
    expect(deviceNotListing([device({ online: false, sandboxesUnread: stale })])).toBeUndefined();
});

test(`names nobody without a slug to match against`, () => {
    const syncing = device({ hostId: undefined, report: pairedTo(`work-abc`) });
    expect(deviceSyncingSandbox([syncing], undefined)).toBeUndefined();
    expect(deviceSyncingSandbox([syncing], ``)).toBeUndefined();
});

// the two addresses

test(`addresses a machine by its key on the Devices tab, and the board by dropping it`, () => {
    // No route is installed here, so the tab is the one inside the sandbox open.
    activeSandboxId.value = `a1b2c3d4e5f6`;
    const devices = insidePath(`a1b2c3d4e5f6`, page.devices());
    expect(deviceRoute(`rog`)).toEqual({ path: devices, query: { device: `rog` } });
    // An empty query, not an absent one: the board must actively clear a `device=` already in the URL.
    expect(boardRoute()).toEqual({ path: devices, query: {} });
});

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
                { sandboxId: `sandbox-19e65c187fa6-sbx-intentic-dev`, mode: `sync`, localDir: `C:\\Users\\radar\\intentic\\workspace-2-19e65c187fa6` },
            ],
        }),
        sandboxes: [{ slug: `sandbox-40ebeea77f90`, container: `intentic-sandbox-sandbox-40ebeea77f90`, running: true, image: `sandbox` }],
    });
const titles = (devices: readonly Device[]): string[] => machineRows(devices, undefined, NOW)[0]!.groups.map((group) => group.title);

test(`titles a pairing whose sandbox runs elsewhere by the account's name, not by its folder`, () => {
    expect(titles([rog()])).toEqual([`workspace-574ea8038415`, `workspace-2-19e65c187fa6`, `sandbox-40ebeea77f90`]);
    expect(titles(withSandboxNames([rog()], ACCOUNT))).toEqual([`phaser`, `workspace-2-19e65c187fa6`, `registry-gate`]);
});

test(`returns a device with nothing to rename as it came`, () => {
    const lone = device();
    expect(withSandboxNames([lone], ACCOUNT)[0]).toBe(lone);
    const named = withSandboxNames([rog()], ACCOUNT);
    expect(withSandboxNames(named, ACCOUNT)[0]).toBe(named[0]);
});

// Runners on omen as they were found (2026-11-21): two containers that read "Unnamed sandbox", one of them this account's
// sandbox's and one another's, with nothing to say which.
const omen = (): Device =>
    device({
        sandboxes: [
            {
                slug: `runner-omen`,
                container: `intentic-sandbox-runner-omen`,
                running: true,
                image: `sandbox`,
                name: `Gaming PC`,
                runnerOf: { url: `https://sandbox-574ea8038415.sbx.intentic.dev`, name: `phaser (old name)` },
            },
            { slug: `runner-omen-runner`, container: `intentic-sandbox-runner-omen-runner`, running: true, image: `sandbox`, runnerOf: { url: `https://sandbox-aaaaaaaaaaaa.example.dev` } },
            { slug: `runner-rig`, container: `intentic-sandbox-runner-rig`, running: true, image: `sandbox` },
        ],
    });

test(`a runner is titled by its name, else its id, and names its parent by this account's name for it`, () => {
    const groups = machineRows(withSandboxNames([omen()], ACCOUNT), undefined, NOW)[0]!.groups;
    expect(groups.map((group) => [group.title, group.subtitle, isUntitled(group)])).toEqual([
        [`Gaming PC`, `runner-omen`, false],
        [`omen-runner`, `runner-omen-runner`, false],
        [`rig`, `runner-rig`, false],
    ]);
    // The account's name wins over the one the runner was last told; a parent the account cannot see keeps its address.
    expect(groups.map((group) => runnerLine(group.sandbox)?.text)).toEqual([`runner of phaser`, `runner of sandbox-aaaaaaaaaaaa.example.dev`, `runner`]);
    expect(runnerLine(groups[0]!.sandbox)?.hint).toBe(`https://sandbox-574ea8038415.sbx.intentic.dev`);
    // A person's sandbox is no runner.
    expect(runnerLine(machineRows([rog()], undefined, NOW)[0]!.groups[2]!.sandbox)).toBeUndefined();
    // Nothing left to rename: returned as it came.
    const named = withSandboxNames([omen()], ACCOUNT);
    expect(withSandboxNames(named, ACCOUNT)[0]).toBe(named[0]);
});

test(`says a pairing is not on the account only once the account has been read, and never of a container`, () => {
    const groups = machineRows(withSandboxNames([rog()], ACCOUNT), undefined, NOW)[0]!.groups;
    expect(groups.map((group) => notOnAccount(group, ACCOUNT))).toEqual([false, true, false]);
    expect(groups.map((group) => notOnAccount(group, []))).toEqual([false, false, false]);
    // A container the account cannot see is not a pairing to drop: removing it there would remove the sandbox.
    const stranger = machineRows([rog()], undefined, NOW)[0]!.groups[2]!;
    expect(notOnAccount(stranger, [{ daemonUrl: `https://sandbox-aaaaaaaaaaaa.sbx.intentic.dev` }])).toBe(false);
});
