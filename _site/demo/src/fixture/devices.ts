import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { EgressOwnerKeysRead } from "@intentic/sandbox-contract/schemas/egress";
import { demoQuiet, deskEdition } from "../mode";
import { DEMO_DAEMON_ORIGIN } from "../transport";
import { demoDeviceReach } from "../deviceReach";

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
    backupStatus: `watching`,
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
    backupStatus: `watching`,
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
    backupStatus: `watching`,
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
    },
    {
        slug: `load-test`,
        name: `load-test`,
        container: `intentic-sandbox-load-test`,
        running: false,
        image: `ghcr.io/intentic/sandbox:latest`,
        resources: { memoryBytes: 8 * GIB, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] },
    },
];

// The containers as the page last left them.
const sandboxes = (): NonNullable<Device[`sandboxes`]> =>
    SANDBOXES.filter((box) => !demoState.removed.has(box.slug)).map((box) => ({ ...box, running: demoState.running.get(box.slug) ?? box.running }));

// What a quiet recording shows of the fleet: the three machines that answer, all healthy. The two laptops that are
// asleep are left off, and the Mac's stopped sync agent (the board's amber edge) is running: states to explore rather
// than a fleet at rest.
export const demoDevices = (now: number): Device[] => (demoQuiet() ? quietFleet(allDevices(now)) : allDevices(now));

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
            features: [`egress`, `remote`, `remote-service`, `reach`],
            reach: demoDeviceReach(),
        },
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
            features: [`egress`, `remote`],
        },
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
        },
        sandboxes: [
            { slug: `ci-runner-1`, name: `ci-runner-1`, container: `intentic-sandbox-ci-runner-1`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true },
            { slug: `ci-runner-2`, name: `ci-runner-2`, container: `intentic-sandbox-ci-runner-2`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true },
            { slug: `ml-eval`, name: `ml-eval`, container: `intentic-sandbox-ml-eval`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true },
            { slug: `nightly-e2e`, name: `nightly-e2e`, container: `intentic-sandbox-nightly-e2e`, running: false, image: `ghcr.io/intentic/sandbox:latest` },
            { slug: `staging-api`, name: `staging-api`, container: `intentic-sandbox-staging-api`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true },
            // This sandbox's own runner here (daemon/machine/peers.ts `build-box`), named and saying whose it is.
            {
                slug: `runner-build-box`,
                name: `Build server`,
                container: `intentic-sandbox-runner-build-box`,
                running: true,
                image: `ghcr.io/intentic/sandbox:stable`,
                runnerOf: { url: DEMO_DAEMON_ORIGIN, name: null },
            },
        ],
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
        },
        sandboxes: [{ slug: `design-system`, name: `design-system`, container: `intentic-sandbox-design-system`, running: true, image: `ghcr.io/intentic/sandbox:latest`, tunnelRunning: true }],
        report: {
            hostname: `studio-mac`,
            os: `darwin`,
            pairings: [
                { sandboxId: `design-system`, mode: `sync`, localDir: `/Users/ada/intentic/design-system`, mirroring: `on`, mutagenStatus: `watching`, backupStatus: `watching` },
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
