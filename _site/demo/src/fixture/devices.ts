import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { EgressOwnerKeysRead } from "@intentic/sandbox-contract/schemas/egress";
import { demoBackupsOf, demoGenerations, demoNoBackups } from "../daemon/backups/generations";
import { demoQuiet, deskEdition } from "../mode";
import { DEMO_DAEMON_ORIGIN } from "../transport";
import { demoDeviceReach } from "../deviceReach";
import { demoStateCopy } from "../stateCopy";

// One of the owner's own computers, as the daemon's device registry reports it. The Devices tab used to answer
// "the demo fixture doesn't serve GET /system/devices", so every control under a paired folder — pause, unpair,
// mirroring, and the two that answer a conflict — could only be read in the source.
//
// A Windows PC with a distro on it, which is the shape that exercises the most: two environments of one machine,
// the folder on the Linux side, and the buttons routed by which side holds it.

const HOUR = 3_600_000;

// A REAL WEDGE, not a tidy one. Two package directories an agent moved in the sandbox, each still here because
// build output nothing syncs is sitting inside it — and beside them one file both ends edited, which is the only
// one of the three a person has to decide. A folder carrying both is what makes the card say two things at once.
const PAIRING: NonNullable<Device[`report`]>[`pairings`][number] = {
    sandboxId: `demo`,
    mode: `sync`,
    localDir: `/home/ada/intentic/acme-shop`,
    mirroring: `on`,
    mutagenStatus: `watching`,
    conflicts: 3,
    conflictedPaths: [
        { path: `packages/acceptance`, local: `untracked`, sandbox: `deleted`, nature: `derived-leftover` },
        { path: `packages/deployments`, local: `untracked`, sandbox: `deleted`, nature: `derived-leftover` },
        { path: `src/pricing/CheckoutPanel.tsx`, local: `modified`, sandbox: `modified`, nature: `both-edited` },
    ],
};

// The other half of what a machine actually holds: a sandbox it keeps the files of and does not run — one living
// somewhere else, or one already gone. A PC collects these, and the list is only worth pruning because they pile up.
const SYNCED_ELSEWHERE: NonNullable<Device[`report`]>[`pairings`][number] = {
    sandboxId: `billing-api`,
    mode: `sync`,
    localDir: `/home/ada/intentic/billing-api`,
    mirroring: `on`,
    mutagenStatus: `watching`,
    paused: true,
};

// The ordinary case the page is mostly read in, and the one the rows above are not: a sandbox this PC both runs and
// keeps the files of, healthy, with a dev server on localhost. Synced on the Windows side, so the PC's two sides each
// hold a folder and a row has to say which side its folder is on.
const RUNS_HERE: NonNullable<Device[`report`]>[`pairings`][number] = {
    sandboxId: `docs-site`,
    mode: `sync`,
    localDir: `C:\\Users\\ada\\intentic\\docs-site`,
    mirroring: `on`,
    mutagenStatus: `watching`,
};

const AGENT = { running: true, pid: 48211, build: `1.275.0`, installed: `1.275.0` };

// The containers this PC's docker actually runs. Without these the fixture served a machine that hosts nothing, so
// every surface built on "which machine runs this sandbox" — the Devices row's Resources… form, the Resources row on
// Overview, the raise offered on an out-of-memory refusal — drew nothing and could only be read in the source.
// `sandbox` is the slug the demo daemon's own origin gives (DEMO_DAEMON_ORIGIN, `sandbox.demo.invalid`), which is
// what makes this the sandbox serving the page rather than a stranger's; the second is a sibling, for the rows that
// have to look different from the self row.
const ENGINE = { memoryBytes: 32 * 1024 ** 3, cpus: 16 };
const GIB = 1024 ** 3;
const TIB = 1024 * GIB;
// What carrying a sandbox between computers needs of each (schemas/hosts.ts): the move itself, its post-quantum channel,
// and the warm copy while it runs. Every computer here moves warm but the small server, whose older agent moves cold.
const MOVES = [`sandbox-move`, `sandbox-move-pq`, `sandbox-move-warm`] as const;
// An agent that backs its sandboxes up onto a drive, keeps a recovery kit, makes one again from its backup, deletes what it
// keeps of one on its own disk, and keeps a week of days and a month of weeks of each: what the computer page's Backups
// section is offered by (daemon/backups/sandboxBackups.handler.ts).
const BACKUPS = [`backup-drive`, `restore-create`, `backup-delete`, ...(demoGenerations ? ([`backup-generations`] as const) : [])] as const;
// An agent whose files a person can look through (daemon/machine/files/homes.ts); the servers' is from before that.
const FILES = [`file-copy`, `file-browse`] as const;
// The PC's facts the placement board weighs a move by: its graphics card, the disk Docker keeps its data on, and its power
// plan, which sleeps after half an hour on mains power, so work left on it overnight stops.
const ADA_PC_ROOM: Pick<NonNullable<Device[`facts`]>, `gpus` | `disk`> = {
    gpus: [{ name: `NVIDIA GeForce RTX 4080`, memoryBytes: 16 * GIB }],
    disk: { path: `/var/lib/docker`, freeBytes: 412 * GIB, totalBytes: 954 * GIB },
};
const adaPcPower = (now: number): NonNullable<NonNullable<Device[`facts`]>[`power`]> => ({
    at: now - HOUR,
    utcOffsetMinutes: 60,
    battery: false,
    findings: [{ id: `sleep-idle`, power: `ac`, afterSeconds: 1800, plans: [`Balanced`], fixable: true, text: `Sleeps after 30 minutes without input on mains power.` }],
});
// A sandbox the PC keeps the files of and runs nowhere any more: the row that only Remove applies to, and the reason
// a list is worth pruning in bulk.
const LEFT_BEHIND: NonNullable<Device[`report`]>[`pairings`][number] = {
    sandboxId: `experiment-7f3e21a9c04d`,
    mode: `sync`,
    localDir: `/home/ada/intentic/old-experiment`,
    mirroring: `on`,
};

// What the page has done to this PC since it loaded: the demo's containers answer Start, Stop and Remove, its folders
// answer Pause, Resume, Unpair and the mirroring switch, and its agent drops the links it was dialling into nothing, so a
// press is followed by the reading it caused.
const demoState = {
    running: new Map<string, boolean>(),
    removed: new Set<string>(),
    unpaired: new Set<string>(),
    paused: new Map<string, boolean>(),
    mirroring: new Map<string, `on` | `off`>(),
    linksForgotten: false,
};

export const setDemoSandboxRunning = (slug: string, running: boolean): void => void demoState.running.set(slug, running);
export const removeDemoSandbox = (slug: string): void => void demoState.removed.add(slug);
export const forgetDemoLinks = (): void => void (demoState.linksForgotten = true);

// Where the page has carried sandboxes (daemon/moves/sandboxMoves.handler.ts): each to the computer it went to, from
// the one it left, which keeps a stopped copy for a week, as ic's engine/moves.blood does.
interface DemoMove {
    readonly from: string;
    readonly to: string;
    readonly at: number;
}
const demoMoves = new Map<string, DemoMove>();
const KEEP_MS = 7 * 24 * HOUR;
export const moveDemoSandbox = (slug: string, move: DemoMove): void => void demoMoves.set(slug, move);

// What the page's backups did (daemon/backups/sandboxBackups.handler.ts): each computer's daily round as its switch left
// it (by card; off until turned on, as on a real computer), each sandbox's newest backup onto a folder, the backups on
// a computer's own disk deleted, the sandboxes a recovery kit gave keys for, and the ones brought back from a folder,
// which their computer then lists.
export interface DemoBackup {
    readonly at: number;
    readonly repo: string;
    readonly snapshot: string;
}
const demoDaily = new Map<string, boolean>();
const demoBackups = new Map<string, DemoBackup>();
const demoBackupsDeleted = new Set<string>();
const demoKeysOpened = new Set<string>();
const demoRestored = new Map<string, { readonly card: string; readonly box: Listed }>();
export const setDemoDailyBackups = (card: string, on: boolean): void => void demoDaily.set(card, on);
export const backUpDemoSandbox = (slug: string, backup: DemoBackup): void => void demoBackups.set(slug, backup);
export const deleteDemoBackup = (slug: string): void => void demoBackupsDeleted.add(slug);
export const openDemoKeys = (slugs: readonly string[]): void => slugs.forEach((slug) => demoKeysOpened.add(slug));
export const demoKeyOpened = (slug: string): boolean => demoKeysOpened.has(slug);
export const restoreDemoSandbox = (card: string, box: Listed): void => void demoRestored.set(box.slug, { card, box });

type Listed = NonNullable<Device[`sandboxes`]>[number];
type KeptCopy = NonNullable<Device[`movedAway`]>[number];

const copyLeftOf = (box: Listed, move: DemoMove): KeptCopy => {
    const copy: KeptCopy = { slug: box.slug, name: box.name ?? box.slug, to: move.to, movedAt: move.at, keepUntil: move.at + KEEP_MS };
    if (box.usage?.diskBytes !== undefined) {
        copy.diskBytes = box.usage.diskBytes;
    }
    return copy;
};

// The fleet with the page's moves made: the container listed by the computer it went to, and its copy by the one it left.
// A move back takes the copy it came back to.
const withMoves = (devices: Device[]): Device[] => {
    if (demoMoves.size === 0) {
        return devices;
    }
    const listed = new Map(devices.flatMap((device) => (device.sandboxes ?? []).map((box) => [box.slug, box] as const)));
    return devices.map((device) => {
        const card = device.card ?? device.key;
        const moved: Device = { ...device };
        for (const [slug, move] of demoMoves) {
            const box = listed.get(slug);
            if (box === undefined || device.sandboxes === undefined) {
                continue;
            }
            moved.sandboxes = (moved.sandboxes ?? []).filter((held) => held.slug !== slug);
            moved.movedAway = (moved.movedAway ?? []).filter((copy) => copy.slug !== slug);
            if (card === move.to) {
                moved.sandboxes.push(box);
            }
            if (card === move.from) {
                moved.movedAway.push(copyLeftOf(box, move));
            }
        }
        return moved;
    });
};

type Pairing = NonNullable<Device[`report`]>[`pairings`][number];

// Which side of the PC keeps which folders, by the door a command is sent through: the Windows side syncs one sandbox,
// the distro the other three.
const PAIRED_ON = new Map<string, readonly Pairing[]>([
    [`ada-pc`, [RUNS_HERE]],
    [`ada-pc::wsl:archlinux`, [PAIRING, SYNCED_ELSEWHERE, LEFT_BEHIND]],
]);

// A sync command as the machine would carry it out: on the one sandbox it names, or on every folder that side keeps
// when it names none (the page's machine-wide switches).
export const switchDemoPairings = (hostId: string, command: string, sandboxId: string | undefined): void => {
    for (const pairing of (PAIRED_ON.get(hostId) ?? []).filter((held) => sandboxId === undefined || held.sandboxId === sandboxId)) {
        const id = pairing.sandboxId;
        if (command === `sync-pause` || command === `sync-resume`) {
            demoState.paused.set(id, command === `sync-pause`);
        } else if (command === `mirror-off` || command === `mirror-on`) {
            demoState.mirroring.set(id, command === `mirror-off` ? `off` : `on`);
        } else if (command === `sync-unpair`) {
            demoState.unpaired.add(id);
        }
    }
};

// What a machine prints for a switch, as its CLI's plain stream: narration, Mutagen's own session lines, and a verdict
// naming each pairing with its folder. Pause and resume answer in full, since that answer is what the row has to tame.
export const demoCommandSaid = (command: string, sandboxId: string | undefined): string => {
    const target = sandboxId ?? `every sandbox`;
    if (command === `sync-pause` || command === `sync-resume`) {
        const verb = command === `sync-pause` ? `pause` : `resume`;
        const folder = `C:\\Users\\ada\\intentic\\${sandboxId ?? `work`}`;
        return [
            `intentic: ${verb === `pause` ? `pausing` : `resuming`} file sync…`,
            `${verb === `pause` ? `Pausing` : `Resuming`} session sync_k3Jx9AbCdEfGhIjKlMn...`,
            `${verb === `pause` ? `Pausing` : `Resuming`} session sync_q8Lm2OpQrStUvWxYzAb...`,
            `intentic: ${verb === `pause` ? `Paused` : `Resumed`} file sync for ${target}:${folder}, ${target}:${folder}#back.`,
        ].join(`\n`);
    }
    return `Ran ${command} for ${target}.`;
};

// A quiet recording (mode.ts `demoQuiet`) keeps the one folder the PC both runs and syncs, and drops the wedge: no
// conflict to decide, no paused sync, no folder left behind by a sandbox that is gone, and no second row naming the
// sandbox the page is served from beside the row that already says "the one you're using".
const QUIET_PAIRED_ON = new Map<string, readonly Pairing[]>([[`ada-pc`, [RUNS_HERE]]]);

// One side's folders as the page last left them.
const pairingsOn = (hostId: string): Pairing[] =>
    ((demoQuiet() ? QUIET_PAIRED_ON : PAIRED_ON).get(hostId) ?? [])
        .filter((pairing) => !demoState.removed.has(pairing.sandboxId) && !demoState.unpaired.has(pairing.sandboxId))
        .map((pairing) => ({
            ...pairing,
            // A folder of another sandbox has its own to say; none of theirs turned the copy on.
            ...(pairing.sandboxId === `demo` ? demoStateCopy(Date.now()) : { stateCopy: { wanted: false } }),
            paused: demoState.paused.get(pairing.sandboxId) ?? pairing.paused,
            mirroring: demoState.mirroring.get(pairing.sandboxId) ?? pairing.mirroring,
        }));

// A port reaches localhost only while its sandbox's folder is still paired here with mirroring on. A quiet recording
// has no port another program already holds.
const portsOn = (hostId: string, ports: NonNullable<Device[`report`]>[`ports`]): NonNullable<Device[`report`]>[`ports`] => {
    const mirrored = new Set(pairingsOn(hostId).filter((pairing) => pairing.mirroring !== `off`).map((pairing) => pairing.sandboxId));
    return ports.filter((port) => mirrored.has(port.sandboxId) && !(demoQuiet() && port.state === `busy`));
};

// Seven links, five of them to sandboxes deleted hours ago: the strip that offers "Forget them", until it is pressed.
const demoLinks = (now: number): NonNullable<NonNullable<Device[`facts`]>[`links`]> =>
    demoState.linksForgotten || demoQuiet() ? { total: 2, unreachable: 0 } : { total: 7, unreachable: 5, unreachableSince: now - 7 * HOUR };

// The PC's own id, which every side of it reports: what a signed change to a sandbox's network fence names.
const ADA_PC_MACHINE = `ada-pc-7f3c9a2e`;

const SANDBOXES: NonNullable<Device[`sandboxes`]> = [
    {
        slug: `sandbox`,
        container: `intentic-sandbox-sandbox`,
        running: true,
        image: `ghcr.io/intentic/sandbox:latest`,
        tunnelRunning: true,
        // Capped well under the engine's size, so a raise has somewhere to go: the offer withdraws itself once the
        // cap reaches everything the engine has.
        resources: { memoryBytes: 16 * GIB, cpus: 8, privileged: true, gpu: false, hostRuntime: [`--privileged`], overlayRuntime: [] },
        // What it takes now, which the placement board weighs a move by (and the copy a move would carry).
        usage: { memoryBytes: 6.2 * GIB, diskBytes: 18.4 * GIB, measuredAt: Date.parse(`2026-10-27T09:40:00Z`) },
        // Fenced to the internet with one way through to the NAS; privileged on runc, and its own card runs commands on
        // this PC, so both of the fence's warnings have something to say. Two refusals to offer an Allow for.
        egress: {
            policy: { profile: `internet-only`, allow: [{ to: `nas.lan`, ports: [445], protocol: `tcp`, note: `Photos share`, from: `owner` }] },
            revision: `7`,
            effectiveProfile: `internet-only`,
            neverAllow: [],
            state: `enforced`,
            match: `network`,
            advisory: true,
            hostShell: true,
            appliedAt: Date.parse(`2026-10-27T08:00:00Z`),
            blocked: [
                { to: `192.168.1.40`, port: 8123, protocol: `tcp`, packets: 14, lastSeenAt: Date.parse(`2026-10-27T09:40:00Z`) },
                { to: `169.254.169.254`, port: 80, protocol: `tcp`, packets: 3, lastSeenAt: Date.parse(`2026-10-27T09:12:00Z`) },
            ],
        },
    },
    {
        slug: `billing-api`,
        container: `intentic-sandbox-billing-api`,
        running: false,
        image: `ghcr.io/intentic/sandbox:latest`,
        resources: { memoryBytes: 8 * GIB, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] },
        usage: { diskBytes: 4.1 * GIB },
        // Fenced while stopped: written, applied at its next start.
        egress: {
            policy: { profile: `internet-only`, allow: [] },
            revision: `2`,
            effectiveProfile: `internet-only`,
            neverAllow: [],
            state: `pending`,
            blocked: [],
        },
    },
    {
        slug: `docs-site`,
        name: `docs-site`,
        container: `intentic-sandbox-docs-site`,
        running: true,
        image: `ghcr.io/intentic/sandbox:latest`,
        tunnelRunning: true,
        resources: { memoryBytes: 4 * GIB, cpus: 2, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] },
        usage: { memoryBytes: 1.4 * GIB, diskBytes: 2.3 * GIB },
    },
    {
        slug: `load-test`,
        name: `load-test`,
        container: `intentic-sandbox-load-test`,
        running: false,
        image: `ghcr.io/intentic/sandbox:latest`,
        resources: { memoryBytes: 8 * GIB, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] },
        usage: { diskBytes: 9.6 * GIB },
    },
];

// Each sandbox's newest backup before the page did any: the PC's taken daily onto its own disk before its round was turned
// off (the stopped billing-api not since it last ran, docs-site none since it moved here), the build server's mostly old
// or never. Null is "this computer has taken none". `bytes` is what the one backup a computer keeps on its own disk takes
// there (`backupBytes`); one onto a drive or a share takes none of it.
const DAY = 24 * HOUR;
const SEEDED_BACKUPS = new Map<string, { readonly ago: number; readonly repo: string; readonly bytes?: number } | null>([
    [`sandbox`, { ago: 20 * HOUR, repo: `C:\\Users\\ada\\.intentic\\backups\\sandbox\\repo`, bytes: 7.9 * GIB }],
    [`billing-api`, { ago: 5 * DAY, repo: `C:\\Users\\ada\\.intentic\\backups\\billing-api\\repo`, bytes: 1.6 * GIB }],
    [`docs-site`, null],
    [`load-test`, { ago: 26 * HOUR, repo: `E:\\intentic-backups` }],
    [`ci-runner-1`, { ago: 9 * DAY, repo: `/home/ci/.intentic/backups/ci-runner-1/repo`, bytes: 4.4 * GIB }],
    [`ci-runner-2`, null],
    [`ml-eval`, { ago: 2 * DAY, repo: `/mnt/nas/intentic-backups` }],
    [`nightly-e2e`, null],
    [`staging-api`, { ago: 30 * HOUR, repo: `/home/ci/.intentic/backups/staging-api/repo`, bytes: 2.1 * GIB }],
]);

// A sandbox's last backup and what its backups take on this disk, as an agent with `backup-drive` lists them. Those deleted
// here leave only one onto a drive, as ic's `backup-delete` does.
const backedUp = (box: DeviceSandbox, now: number): DeviceSandbox => {
    const deleted = demoBackupsDeleted.has(box.slug) || demoNoBackups;
    const seeded = deleted ? undefined : SEEDED_BACKUPS.get(box.slug);
    const backupBytes = seeded?.bytes ?? null;
    const taken = demoBackups.get(box.slug);
    if (taken !== undefined) {
        return { ...box, lastBackup: { at: taken.at, repo: taken.repo, snapshot: taken.snapshot }, backupBytes };
    }
    if (box.lastBackup !== undefined) {
        return { ...box, backupBytes: box.backupBytes ?? null };
    }
    return { ...box, lastBackup: seeded === undefined || seeded === null ? null : { at: now - seeded.ago, repo: seeded.repo }, backupBytes };
};

// Each with that, and what its computer keeps of it, beside the sandboxes restored onto it. An older agent says nothing of
// backups, as a real one does.
const withBackups = (devices: Device[], now: number): Device[] =>
    devices.map((device) => {
        if (device.facts?.features?.includes(`backup-drive`) !== true || device.sandboxes === undefined) {
            return device;
        }
        const card = device.card ?? device.key;
        const restored = [...demoRestored.values()].filter((entry) => entry.card === card).map((entry) => entry.box);
        const listed = [...device.sandboxes.filter((box) => !demoRestored.has(box.slug)), ...restored];
        return {
            ...device,
            sandboxes: listed.map((box) => {
                const row = backedUp(box, now);
                const newest = row.lastBackup && row.backupBytes ? { at: row.lastBackup.at, bytes: row.backupBytes } : undefined;
                return demoGenerations ? { ...row, backups: demoBackupsOf(card, box.slug, newest, now) } : row;
            }),
        };
    });

// The containers as the page last left them.
const sandboxes = (): NonNullable<Device[`sandboxes`]> =>
    SANDBOXES.filter((box) => !demoState.removed.has(box.slug)).map((box) => ({ ...box, running: demoState.running.get(box.slug) ?? box.running }));

// What a quiet recording shows of the fleet: the three machines that answer, all healthy. The two laptops that are
// asleep are left off, and the Mac's stopped sync agent (the board's amber edge) is running: states to explore rather
// than a fleet at rest.
export const demoDevices = (now: number): Device[] => {
    const devices = withBackups(withMoves(allDevices(now)), now);
    return demoQuiet() ? quietFleet(devices) : devices;
};

const QUIET_AWAY = new Set([`old-thinkpad`, `ada-air`]);

// The same fleet as a maker's (mode.ts `deskEdition`): the build server is the house's server, and what the machines run
// is named for a shop's work rather than a codebase's. Names only: every slug, port and pairing stays as it is. The
// stopped containers are left off, since the account's own names for those (platform.ts) are a developer's.
const DESK_MACHINES = new Map([[`build-box`, `home-server`]]);
const DESK_SANDBOXES = new Map([
    [`docs-site`, `family-photos`],
    [`staging-api`, `shop-site`],
    [`ci-runner-1`, `orders`],
    [`ci-runner-2`, `newsletter-archive`],
    [`ml-eval`, `photo-archive`],
    [`design-system`, `portfolio`],
]);
const forDesk = (device: Device): Device => {
    if (!deskEdition) {
        return device;
    }
    const name = DESK_MACHINES.get(device.label) ?? device.label;
    const renamed: Device = { ...device, label: name };
    // The hostname is renamed with the label, or the tile would print it beside the new name as a second one.
    if (device.facts !== undefined) {
        renamed.facts = { ...device.facts, hostname: name };
    }
    if (device.report !== undefined) {
        renamed.report = { ...device.report, hostname: name };
    }
    if (device.sandboxes !== undefined) {
        renamed.sandboxes = device.sandboxes.filter((box) => box.running).map((box) => ({ ...box, name: DESK_SANDBOXES.get(box.slug) ?? box.name }));
    }
    return renamed;
};

const quietFleet = (devices: Device[]): Device[] =>
    devices
        .filter((device) => !QUIET_AWAY.has(device.key))
        .map((device) =>
            device.report?.agent?.running === false ? { ...device, report: { ...device.report, agent: { ...device.report.agent, running: true, pid: 51_207 } } } : device,
        )
        .map(forDesk);

const allDevices = (now: number): Device[] => [
    {
        key: `ada-pc`,
        label: `ada-pc`,
        hostId: `ada-pc`,
        card: `ada-pc`,
        machineId: ADA_PC_MACHINE,
        online: true,
        platform: `windows`,
        agentVersion: `1.275.0`,
        lastSeen: now - 4_000,
        // `facts.os` is the OS's own name for itself, which is what a row's title is drawn from; the platform slug
        // lives in `platform` beside it.
        facts: {
            hostname: `ada-pc`,
            os: `Microsoft Windows 11 Home`,
            arch: `x64`,
            shell: `pwsh`,
            home: `C:\\Users\\ada`,
            roots: [`C:\\Users\\ada`],
            wslDistros: [`archlinux`],
            engine: ENGINE,
            links: demoLinks(now),
            // `live-apply`: an approved change that only adds steps goes into the running sandbox (the Environment card's Apply now).
            features: [`egress`, `remote`, `remote-service`, `reach`, `live-apply`, `second-computer`, ...MOVES, ...BACKUPS, ...FILES],
            sandboxBackups: demoDaily.get(`ada-pc`) ?? false,
            reach: demoDeviceReach(),
            ...ADA_PC_ROOM,
            power: adaPcPower(now),
        },
        manages: true,
        sandboxes: sandboxes(),
        report: {
            hostname: `ada-pc`,
            os: `win32`,
            pairings: pairingsOn(`ada-pc`),
            ports: portsOn(`ada-pc`, [{ port: 4321, host: `127.0.0.1`, sandboxId: RUNS_HERE.sandboxId, state: `mirrored`, command: `node astro dev` }]),
            agent: AGENT,
            capturedAt: now - 4_000,
        },
    },
    {
        // The distro of that same PC: same hostname, so the two fold into one machine, and this is the side
        // holding the folder — which is what decides where a sync button is sent. Its door is a connection of the
        // PC's card (`<card>::wsl:<distro>`), the shape the daemon addresses an environment by.
        key: `ada-pc:wsl`,
        label: `Arch Linux`,
        hostId: `ada-pc::wsl:archlinux`,
        card: `ada-pc`,
        machineId: ADA_PC_MACHINE,
        online: true,
        platform: `linux`,
        agentVersion: `1.275.0`,
        lastSeen: now - 3_000,
        // One Docker engine serves a PC and every distro on it, so this side answers for the same containers and
        // reports the same engine; `hostRunningSandbox` picking either door is correct, not a conflict.
        facts: {
            hostname: `ada-pc`,
            os: `Arch Linux`,
            arch: `x64`,
            shell: `/usr/bin/zsh`,
            home: `/home/ada`,
            roots: [`/home/ada`],
            wsl: { distro: `archlinux` },
            engine: ENGINE,
            features: [`egress`, `remote`, `live-apply`, `second-computer`, ...MOVES, ...BACKUPS, ...FILES],
            sandboxBackups: demoDaily.get(`ada-pc`) ?? false,
            ...ADA_PC_ROOM,
        },
        manages: true,
        sandboxes: sandboxes(),
        report: {
            hostname: `ada-pc`,
            os: `linux`,
            wsl: { distro: `archlinux` },
            pairings: pairingsOn(`ada-pc::wsl:archlinux`),
            ports: portsOn(`ada-pc::wsl:archlinux`, [
                { port: 5173, host: `127.0.0.1`, sandboxId: `demo`, state: `mirrored`, command: `node vite` },
                { port: 6379, host: `127.0.0.1`, sandboxId: `demo`, state: `busy`, command: `redis-server *:6379` },
            ]),
            agent: AGENT,
            capturedAt: now - 3_000,
        },
    },
    {
        // A machine seen a while ago and not answering now: the row that must stay readable with every button gone.
        // `Darwin 24.1.0` is what a Mac's agent really says of itself (describe.ts reads no /etc/os-release there), and
        // `gap` is what the daemon really sets on an enrolled machine with no socket.
        key: `ada-air`,
        label: `ada-air`,
        hostId: `ada-air`,
        card: `ada-air`,
        online: false,
        gap: `offline`,
        platform: `macos`,
        agentVersion: `1.271.0`,
        lastSeen: now - 6 * HOUR,
        facts: { hostname: `ada-air`, os: `Darwin 24.1.0`, arch: `arm64`, shell: `/bin/zsh`, home: `/Users/ada`, roots: [`/Users/ada`] },
    },
    // A fleet, not a pair: the board has to scan at six machines as well as at two, so the demo carries the shapes a real
    // account collects. A build server holding most of the containers; a second Mac whose agent stopped; a laptop asleep
    // for days. Static, since no flow on the board acts on them; their own pages read and refuse like any other.
    {
        key: `build-box`,
        label: `build-box`,
        hostId: `build-box`,
        card: `build-box`,
        online: true,
        platform: `linux`,
        agentVersion: `1.275.0`,
        lastSeen: now - 2_000,
        facts: {
            hostname: `build-box`,
            os: `Ubuntu 24.04.1 LTS (kernel 6.8.0-45-generic)`,
            arch: `x64`,
            shell: `/bin/bash`,
            home: `/home/ci`,
            roots: [`/home/ci`],
            engine: { memoryBytes: 128 * GIB, cpus: 32 },
            // Big, always on (a power reading with nothing that would stop it), and no graphics card: where a sandbox
            // goes to keep working at night, and where one asking for a GPU is told of the PC's.
            // Daily backups off, as on every computer until its owner turns them on.
            features: [`second-computer`, ...MOVES, ...BACKUPS],
            sandboxBackups: demoDaily.get(`build-box`) ?? false,
            gpus: [],
            disk: { path: `/var/lib/docker`, freeBytes: 1.4 * TIB, totalBytes: 2 * TIB },
            power: { at: now - HOUR, utcOffsetMinutes: 60, findings: [] },
        },
        manages: true,
        sandboxes: [
            {
                slug: `ci-runner-1`,
                name: `ci-runner-1`,
                container: `intentic-sandbox-ci-runner-1`,
                running: true,
                image: `ghcr.io/intentic/sandbox:latest`,
                tunnelRunning: true,
                usage: { memoryBytes: 3.8 * GIB, diskBytes: 11 * GIB },
            },
            {
                slug: `ci-runner-2`,
                name: `ci-runner-2`,
                container: `intentic-sandbox-ci-runner-2`,
                running: true,
                image: `ghcr.io/intentic/sandbox:latest`,
                tunnelRunning: true,
                usage: { memoryBytes: 4.1 * GIB, diskBytes: 12 * GIB },
            },
            // Shaped for a GPU this server does not have: the card that says the PC has one.
            {
                slug: `ml-eval`,
                name: `ml-eval`,
                container: `intentic-sandbox-ml-eval`,
                running: true,
                image: `ghcr.io/intentic/sandbox:latest`,
                tunnelRunning: true,
                resources: { memoryBytes: 32 * GIB, cpus: 8, privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] },
                usage: { memoryBytes: 22.5 * GIB, diskBytes: 64 * GIB },
            },
            {
                slug: `nightly-e2e`,
                name: `nightly-e2e`,
                container: `intentic-sandbox-nightly-e2e`,
                running: false,
                image: `ghcr.io/intentic/sandbox:latest`,
                usage: { diskBytes: 7.2 * GIB },
            },
            {
                slug: `staging-api`,
                name: `staging-api`,
                container: `intentic-sandbox-staging-api`,
                running: true,
                image: `ghcr.io/intentic/sandbox:latest`,
                tunnelRunning: true,
                usage: { memoryBytes: 2.9 * GIB, diskBytes: 5.4 * GIB },
            },
            // This sandbox's own runner here (daemon/machine/peers.ts `build-box`), named and saying whose it is.
            {
                slug: `runner-build-box`,
                name: `Build server`,
                container: `intentic-sandbox-runner-build-box`,
                running: true,
                image: `ghcr.io/intentic/sandbox:stable`,
                runnerOf: { url: DEMO_DAEMON_ORIGIN, name: null },
                usage: { memoryBytes: 1.6 * GIB, diskBytes: 3 * GIB },
            },
        ],
        // The stopped copy it still keeps of docs-site, which moved to the PC two days ago: what "Move back" offers.
        movedAway: [{ slug: `docs-site`, name: `docs-site`, to: `ada-pc`, movedAt: now - 2 * 24 * HOUR, keepUntil: now + 5 * 24 * HOUR, diskBytes: 2.1 * GIB }],
        report: {
            hostname: `build-box`,
            os: `linux`,
            pairings: [],
            ports: [
                { port: 8080, host: `127.0.0.1`, sandboxId: `staging-api`, state: `mirrored`, command: `node server.js` },
                { port: 9229, host: `127.0.0.1`, sandboxId: `staging-api`, state: `mirrored`, command: `node --inspect` },
            ],
            agent: AGENT,
            capturedAt: now - 2_000,
        },
    },
    // A small always-on box in a cupboard: little memory, an agent a release behind that moves cold (no warm copy), and
    // the target the demo's move gate refuses until it is updated (daemon/moves/sandboxMoves.handler.ts).
    {
        key: `mini-server`,
        label: `mini-server`,
        hostId: `mini-server`,
        card: `mini-server`,
        online: true,
        platform: `linux`,
        agentVersion: `1.271.0`,
        lastSeen: now - 6_000,
        facts: {
            hostname: `mini-server`,
            os: `Debian GNU/Linux 12 (bookworm)`,
            arch: `x64`,
            shell: `/bin/bash`,
            home: `/home/ada`,
            roots: [`/home/ada`],
            engine: { memoryBytes: 8 * GIB, cpus: 4 },
            features: [`sandbox-move`, `sandbox-move-pq`],
            gpus: [],
            disk: { path: `/var/lib/docker`, freeBytes: 151 * GIB, totalBytes: 234 * GIB },
            power: { at: now - HOUR, utcOffsetMinutes: 60, findings: [] },
        },
        manages: true,
        sandboxes: [
            {
                slug: `home-automation`,
                name: `home-automation`,
                container: `intentic-sandbox-home-automation`,
                running: true,
                image: `ghcr.io/intentic/sandbox:latest`,
                tunnelRunning: true,
                usage: { memoryBytes: 1.1 * GIB, diskBytes: 3.2 * GIB },
            },
        ],
        report: {
            hostname: `mini-server`,
            os: `linux`,
            pairings: [],
            ports: [],
            agent: { ...AGENT, build: `1.271.0`, installed: `1.271.0` },
            capturedAt: now - 6_000,
        },
    },
    {
        key: `studio-mac`,
        label: `studio-mac`,
        hostId: `studio-mac`,
        card: `studio-mac`,
        online: true,
        platform: `macos`,
        agentVersion: `1.275.0`,
        lastSeen: now - 5_000,
        facts: {
            hostname: `studio-mac`,
            os: `Darwin 24.1.0`,
            arch: `arm64`,
            shell: `/bin/zsh`,
            home: `/Users/ada`,
            roots: [`/Users/ada`],
            engine: { memoryBytes: 24 * GIB, cpus: 10 },
            features: [`second-computer`, ...MOVES, ...FILES],
        },
        // Its card lists its containers ("Run commands") and does not let them be made or moved: the line under the
        // placement board's columns that says so, with the switch.
        manages: false,
        sandboxes: [{ slug: `design-system`, name: `design-system`, container: `intentic-sandbox-design-system`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true }],
        report: {
            hostname: `studio-mac`,
            os: `darwin`,
            pairings: [
                { sandboxId: `design-system`, mode: `sync`, localDir: `/Users/ada/intentic/design-system`, mirroring: `on`, mutagenStatus: `watching` },
            ],
            ports: [],
            // The sync agent is installed and not running: what the board's amber edge is for.
            agent: { running: false, build: `1.275.0`, installed: `1.275.0` },
            capturedAt: now - 5_000,
        },
    },
    {
        key: `old-thinkpad`,
        label: `old-thinkpad`,
        hostId: `old-thinkpad`,
        card: `old-thinkpad`,
        online: false,
        gap: `offline`,
        platform: `linux`,
        agentVersion: `1.262.0`,
        lastSeen: now - 3 * 24 * HOUR,
        facts: {
            hostname: `old-thinkpad`,
            os: `Fedora Linux 40 (Workstation Edition)`,
            arch: `x64`,
            shell: `/bin/bash`,
            home: `/home/ada`,
            roots: [`/home/ada`],
            engine: { memoryBytes: 16 * GIB, cpus: 8 },
        },
        sandboxes: [{ slug: `side-project`, name: `side-project`, container: `intentic-sandbox-side-project`, running: false, image: `ghcr.io/intentic/sandbox:latest` }],
    },
];

// The office network this sandbox reaches into: a FortiGate tunnel to the warehouse LAN and the NAS on it, where the
// supplier price lists live. The two connections the VPN and disk tiles draw their rows from; daemon/liveLinks.ts
// keeps whether each is up. Secret-stripped as the daemon echoes them.
export const linkCapabilities: CapabilitySummary[] = [
    {
        id: `office-vpn`,
        kind: `vpn`,
        status: { state: `active` },
        config: { provider: `fortinet`, server: `vpn.acme.dev`, port: 443, username: `ada`, autoConnect: `off` },
        secrets: [`password`],
    },
    {
        id: `warehouse-nas`,
        kind: `netdisk`,
        status: { state: `active` },
        config: { provider: `smb`, server: `nas.acme.internal`, share: `suppliers`, username: `acme-agent`, access: `read`, version: `auto`, autoMount: `off` },
        secrets: [`password`],
    },
];

// What a loosening of a network fence is signed over: the demo owner's one passkey, and the NAS their SSH card dials,
// offered as an exception.
export const demoEgressOwnerKeys = (): EgressOwnerKeysRead => ({
    ownerKeys: {
        rpId: globalThis.location?.hostname ?? `localhost`,
        origins: [globalThis.location?.origin ?? `http://localhost`],
        keys: [{ id: `ZGVtby1wYXNza2V5`, alg: -7, jwk: { kty: `EC`, crv: `P-256`, x: `demo`, y: `demo` }, name: `This laptop` }],
    },
    credentials: [{ id: `ZGVtby1wYXNza2V5`, transports: [`internal`] }],
    owner: true,
    slug: `sandbox`,
    suggestions: [{ to: `192.168.1.5`, ports: [22], protocol: `tcp`, from: `nas-ssh`, note: `SSH host (nas-ssh)` }],
});
