// hosts: the user's own connected devices (the `host` capability's live half)
import { z } from "zod";
import { BackupTroubleSchema } from "./backup-trouble.js";
import { CiDiskSchema, CiDiskTroubleSchema } from "./ci-disk.js";
import { HostPowerSchema } from "./host-power.js";
import { HostReachSchema } from "./host-reach.js";
import { WslMemorySchema } from "./wsl-memory.js";
import { IntenticOsFactsSchema } from "./intentic-os.js";
// Manifest says which machines are intended; this says which actually hold a socket now. Nothing persists across a
// daemon restart except the enrollment itself, so a closed laptop reads offline within a heartbeat.

// Which WSL distro a Linux agent runs inside. Windows and every distro it hosts answer `hostname` with the same string
// while being separate filesystems running separate agents, so this is what keeps a distro apart from the install
// hosting it. `distro` is WSL's own name for it ("Arch", "Ubuntu-22.04"), empty when the distro won't say.
export const WslEnvironmentSchema = z.object({ distro: z.string() });
export type WslEnvironment = z.infer<typeof WslEnvironmentSchema>;

// WHICH PHYSICAL COMPUTER A DOOR IS ON. The machine agent mints this once, at install, and keeps it in its own state
// (`~/.intentic/machine/machine-id`); a WSL distro's agent is handed its Windows side's, since a distro is an
// environment of the PC, not a second computer. It is what an enrollment, a sync enrollment and a device row are
// joined on — never a hostname, which WSL shares between a PC and its distros and a user can rename.
export const MachineIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
// An id the daemon stands in for a machine that has not said its own yet (an enrollment made before agents reported
// one): named after the card, so every environment of that card shares it until each reports the real id. Never
// sent by an agent, and never the join key of two different cards.
export const derivedMachineId = (card: string): string => `card:${card}`;
export const isDerivedMachineId = (machineId: string): boolean => machineId.startsWith("card:");

// Which computer and which OS install on it is enrolling (`environmentKeyOf`), as the machine agent says it when it
// redeems a pairing. Both optional, since an agent older than either says nothing.
export const MachineIdentitySchema = z.object({
    machineId: MachineIdSchema.optional(),
    environment: z.string().min(1).optional(),
});
export type MachineIdentity = z.infer<typeof MachineIdentitySchema>;

// (2026-10-20) The body of POST /system/hosts/enroll: the redeeming agent's identity, so the enrollment is written with
// its real machine id instead of the card's derived one and joins that machine's sync row from its first write. Before
// this the route took no body and the id was learned only at the agent's first connect, which left a freshly paired
// computer as two machine cards until then. An agent older than it sends none, and the daemon reads one it cannot parse
// as none. Kept here rather than beside the answer (peer-enrollment.ts), which the browser extension bundles.
// (2026-12-21) `key` asks for this sandbox's files as well, which was a second enrollment through a door of its own (POST
// /system/authorized-key): granted when the pairing is good for them, and answered in HostEnrollmentAnswerSchema.
export const PeerEnrollmentRequestSchema = MachineIdentitySchema.extend({
    // One authorized_keys line; its comment names the computer while it has no card of its own.
    key: z.string().optional(),
});
export type PeerEnrollmentRequest = z.infer<typeof PeerEnrollmentRequestSchema>;

// How many skipped lines an agent sends in its upkeep summary at most; the counts cover the rest.
export const UPKEEP_SKIPPED_SHOWN = 10;

// What the machine agent's own upkeep found in this environment at its last pass (its device reconciler, run at start
// and every six hours): how many leftovers of each kind it found and how many it put right, and the first
// UPKEEP_SKIPPED_SHOWN of those it left, each with why. Kinds are the agent's words (`retired-files`, `trash`,
// `login-entry`…), read as strings, so a kind a newer agent adds is one more key rather than a facts row that fails to
// parse; for the same reason the cap on `skipped` is the sender's, not checked here. `at` is epoch ms.
export const DeviceUpkeepSchema = z.object({
    at: z.number(),
    found: z.record(z.string(), z.number()),
    fixed: z.record(z.string(), z.number()),
    skipped: z.array(z.object({ kind: z.string(), what: z.string(), why: z.string() })),
});
export type DeviceUpkeep = z.infer<typeof DeviceUpkeepSchema>;

// (2026-12-08) Whether run_command's `admin` can run on this computer for the sandbox reading the facts, as far as the
// agent sees without running anything (machine `tools/admin/admin-ready.ts`): the lock screen and admin prompts service it
// goes through is installed, serves administrator runs and pins this sandbox's key. `available: false` is what the
// daemon refuses on before any card (`adminBarred`, hosts/admin/host-admin-ask.ts), since no yes could make the run
// happen: the owner approved six such cards in two weeks only for the device to refuse them. `reason` is remoted's own
// word (`not-installed`, `outdated`, `untrusted`), `text` the owner step as the agent says it after a refused run.
// `available: true` is "nothing seen stops it", not a promise. Loose on purpose, so a newer agent's reading never fails
// an older daemon's facts.
export const AdminRunsFactsSchema = z.object({
    available: z.boolean(),
    reason: z.string().optional(),
    text: z.string().optional(),
});
export type AdminRunsFacts = z.infer<typeof AdminRunsFactsSchema>;

// What a machine reports once at connect (`host.describe`), cached until it reconnects: the skill pack says how to
// drive Windows, this says which Windows it is.
export const DeviceFactsSchema = z.object({
    // The feature advertisement and cached GPU inventory have distinct clocks.
    featuresAt: z.number().optional(),
    gpusAt: z.number().optional(),
    // The computer this environment is on (MachineIdSchema). Absent from an agent older than the field.
    machineId: MachineIdSchema.optional(),
    // The OS's own name for itself, e.g. "Windows 11 Pro 24H2".
    os: z.string(),
    arch: z.string(),
    // The shell run_command actually spawns, so the agent writes for the right one from its first command.
    shell: z.string(),
    // The machine's home directory, and the default root when the capability declares none.
    home: z.string(),
    // Roots in force right now (the capability's `roots`, or [home]), the agent sees its own boundary.
    roots: z.array(z.string()),
    // Docker engine's size (WSL guest on Windows, Desktop VM on macOS, host on Linux); the ceiling a sandbox's share is
    // bounded by.
    engine: z.object({ memoryBytes: z.number(), cpus: z.number() }).optional(),
    // OS hostname, for the owner to read. Not a join key: `machineId` is.
    hostname: z.string().optional(),
    // Present only inside a WSL distro.
    wsl: WslEnvironmentSchema.optional(),
    // Windows only: the distros `wsl -l -q` lists, the names `run_command`'s `in: "wsl:<name>"` accepts.
    wslDistros: z.array(z.string()).optional(),
    // What this machine's agent is holding links to, and how many of them are to sandboxes the platform has said no
    // longer exist (since 2026-11-17; before, any link that had failed twenty dials, a sandbox merely down included).
    // COUNTS AND AN AGE ONLY: the rest are other sandboxes' addresses, and a sandbox has no business learning its
    // siblings'. Absent from an agent older than this field, which is why "none unreachable" is not the same value as
    // "did not say".
    links: z.object({ total: z.number(), unreachable: z.number(), unreachableSince: z.number().optional() }).optional(),
    // Which of the optional ops this agent AND the `ic` it drives implement (DeviceFeatureSchema), for a page to offer
    // only what works and for the daemon to refuse an op before sending it. Strings on the wire, so a newer agent's
    // feature never fails an older daemon's read; `deviceFeatures` keeps the ones this build knows. Nothing is
    // detected by a field's presence any more: the device RPC inputs are strict, and an agent rejects a field it does
    // not know rather than dropping it.
    features: z.array(z.string()).optional(),
    // Why the `ic` this agent drives is older than the agent, as one sentence, when fetching the current one failed:
    // what explains `features` missing what this agent's release has (a stale ic has no logs verb and no `--set`).
    // Absent when ic is current, and from an agent older than the field.
    icOutOfDate: z.string().optional(),
    // The agent's last upkeep pass in this environment (DeviceUpkeepSchema): whether a release brought this machine to
    // the current shape, read rather than assumed. Absent before the first pass, and from an agent older than the field.
    upkeep: DeviceUpkeepSchema.optional(),
    // How the agent before this one ended, as one sentence (watchdog kill, crash, update, reboot), so a device that
    // dropped off says why once it is back. Absent on a first start, and from an agent older than the field.
    previousExit: z.string().optional(),
    // Which ic answers on this machine and what steers it: an old ic.exe installed from a leftover IC_URL looked like
    // a daemon bug for an afternoon. Override values are the agent's own redaction (secret-looking ones by length).
    ic: z.object({ path: z.string(), version: z.string(), modified: z.string().optional() }).optional(),
    icOverrides: z.array(z.string()).optional(),
    // (2026-10-13) Present only on Intentic OS (`/usr/lib/intentic-os/release.json`): which edition, version and channel
    // the machine boots, so the daemon tells the agent it may be this box's steward and the os_* tools are there. `os`
    // above stays the human name. Absent everywhere else, and from an agent older than the field.
    intenticOs: IntenticOsFactsSchema.optional(),
    // (2026-11-22) What this computer's OS would do to work left running on it: a power plan that sleeps it, a lid that
    // does, an update restart in the night (HostPowerSchema, host-power.ts). Said by the environment that owns those
    // settings (Windows' native side, a Linux or macOS host), never by a WSL distro. Absent from an agent older than the
    // field, and where the settings could not be read.
    power: HostPowerSchema.optional(),
    // (2026-11-26) The WSL2 VM's `memory=` and, when it is too big for this PC, the size proposed for it (WslMemorySchema,
    // wsl-memory.ts). Said by Windows' own side alone, once it has read `.wslconfig`; absent everywhere else and from an
    // agent older than the field.
    wslMemory: WslMemorySchema.optional(),
    // (2026-12-06) Whether a person away from this computer can still reach it: each setting that would put it to sleep,
    // lock it behind a sign-in nobody remote can give, or leave it with no screen to show (HostReachSchema,
    // host-reach.ts). Said by the environment that owns those settings (Windows' native side, a Linux host), never by a
    // WSL distro. Absent from an agent older than the field, and where the settings could not be read.
    reach: HostReachSchema.optional(),
    // (2026-12-09) The disk the Docker engine keeps its data on (its data root, inside the WSL VM or Desktop VM where
    // there is one): where a sandbox moved here would land, so the placement board can say whether it fits before the
    // drop. Absent from an agent older than the field, and where no engine answered.
    disk: z.object({ path: z.string(), freeBytes: z.number().nonnegative(), totalBytes: z.number().nonnegative() }).optional(),
    // (2026-12-15) Whether this agent's daily backup round is on (machine.json `sandboxBackups`, off unless written true):
    // the editor's Backups section shows it and what it costs in disk. Absent from an agent older than the field.
    sandboxBackups: z.boolean().optional(),
    // (2026-12-09) The GPUs the engine can hand a container (`--gpus`), by the vendor's own name and, when it says, their
    // memory. An empty list is "looked, none"; absent is "did not say" (an older agent, no engine).
    gpus: z.array(z.object({ name: z.string(), memoryBytes: z.number().nonnegative().optional() })).optional(),
    // (2026-12-08) Whether an administrator run could happen here for the sandbox on this link (AdminRunsFactsSchema).
    // Said by Windows' own side alone, where remoted's service status was read; absent from an agent older than the
    // field and where it could not be read, which leaves the run to the device to refuse after the card, as before.
    adminRuns: AdminRunsFactsSchema.optional(),
});
export type DeviceFacts = z.infer<typeof DeviceFactsSchema>;

/* WHAT THE WSL2 VM HOLDS OF IT, AND WHAT IT HAS FREE BUT CANNOT GIVE BACK (2026-11-26). The VM hands free memory back to
   Windows through free page reporting, which reports only free blocks of at least 2^page_reporting_order pages (WSL's
   kernel line sets 5: 128 KiB). Free memory in smaller blocks stays charged to Windows as the VM's. On rog that day it
   was 2.0-2.6 GB most of the time, and 5.3 of the 8.4 GB a cache drop had just freed. So beside Windows' own figures the
   Windows side says the VM's footprint (`vm`) and, when a distro is already running to read it through (WSL is never
   booted for this), the guest's free memory split at the reporting order (`guestFree`, from /proc/buddyinfo). Both are
   read on their own pace, not per heartbeat, so each carries when; both are absent from an agent older than them, from a
   PC whose VM is not running, and from every side but Windows'. */
const HostVmMemorySchema = z.object({
    // vmmemWSL's working set: the VM's footprint in Windows' RAM, in bytes. 0: the VM was not running.
    workingSetBytes: z.number().nonnegative(),
    // vmmemWSL's private bytes: what Windows charges the VM, in RAM or pushed out of it, in bytes. Above the working set
    // by what Windows has pushed out (3.5 GiB on rog, 2026-11-26). Absent where only the working set was read.
    privateBytes: z.number().nonnegative().optional(),
    // When it was read, in epoch ms.
    at: z.number(),
});
export type HostVmMemory = z.infer<typeof HostVmMemorySchema>;

const GuestFreeMemorySchema = z.object({
    // Free inside the VM in blocks free page reporting hands back to Windows (2^reportingOrder pages or larger), in bytes.
    reportableBytes: z.number().nonnegative(),
    // Free inside the VM in smaller blocks: memory the VM does not use, still charged to Windows. In bytes.
    strandedBytes: z.number().nonnegative(),
    // The kernel's page_reporting_order as read.
    reportingOrder: z.number().int().nonnegative(),
    // The order the agent lowered it from, while it holds it lowered (machine `environments/wsl-page-reporting.ts`).
    loweredFrom: z.number().int().nonnegative().optional(),
    // When it was read, in epoch ms.
    at: z.number(),
});
export type GuestFreeMemory = z.infer<typeof GuestFreeMemorySchema>;

/* THE HOST'S OWN MEMORY, ON EVERY HEARTBEAT (2026-11-02). A sandbox on a Windows PC runs inside Docker Desktop's WSL2
   VM, so everything it reads about memory (its cgroup, the VM's /proc/meminfo) is the VM's. On 2026-11-02 rog's Windows
   was down to 1.1 GB available while the VM held 20 GB, half of it file cache, and the sandbox's heavy-command queue
   kept admitting builds until Windows paged itself into a 43 s freeze. So the Windows side's agent answers the daemon's
   heartbeat (`ping`, every HOST_HEARTBEAT_MS) with what Windows has, and the daemon holds heavy work back while the
   machine that runs it is short. Only the Windows side says it: a distro's agent would read the same VM the sandbox
   already reads, a Linux host's containers read the host kernel's meminfo themselves, and macOS's `os.freemem()` counts
   free pages only, not what the system could give, so it would read short all the time. */
const HostMemorySchema = z.object({
    // Physical memory the OS could hand out now (Windows' ullAvailPhys, standby cache included), in bytes.
    availableBytes: z.number().nonnegative(),
    totalBytes: z.number().positive(),
    // A malformed one reads as missing rather than costing the sandbox Windows' own figures above.
    vm: HostVmMemorySchema.optional().catch(undefined),
    guestFree: GuestFreeMemorySchema.optional().catch(undefined),
});
export type HostMemory = z.infer<typeof HostMemorySchema>;

/* THE HOST'S GPU RESETS AND CRASHES, ON EVERY HEARTBEAT (2026-11-03). On 2026-11-02 a sandbox agent rendered a page on
   rog's display GPU through WSL (Mesa d3d12 over /dev/dxg); the driver lost the device (LiveKernelEvent 0x141) and the
   PC powered off. All the sandbox could say afterwards was "killed without warning". So the Windows side's agent reads
   Windows' own record of such events (the event log: a GPU timeout or reset, a bluescreen, an unexpected power-off) and
   answers each heartbeat with those of the last day; the daemon keeps every one it has not seen, names them where it
   explains a restart, and pauses GPU work after a GPU reset that came while it was using the GPU, until the owner
   resumes it (the daemon's hosts/gpu/gpu-pause.ts). */
export const HostCrashEventSchema = z.object({
    // Stable across heartbeats, so the daemon keeps each once: the log and its record id (`System:48213`), or a WER
    // report's own id (`WER:<guid>`), since Windows logs a queued report again every few minutes.
    id: z.string().min(1).max(120),
    // When it happened, ISO 8601 UTC: when Windows logged it, or a WER report's dump time. A Kernel-Power 41 is logged as
    // Windows boots again, after the power-off.
    at: z.string().min(1),
    // `gpu-reset`: the display driver timed out or was reset (LiveKernelEvent 141/117/116, Display 4101, a 0x116/0x117
    // bluescreen). `host-crash`: Windows itself went down (Kernel-Power 41, any other bluescreen).
    kind: z.enum(["gpu-reset", "host-crash"]),
    // Windows' name for it: "LiveKernelEvent 141", "Display 4101", "Kernel-Power 41", "BugCheck 0x116".
    code: z.string().min(1).max(80),
    // Windows' own first line about it, trimmed.
    detail: z.string().max(400).optional(),
});
export type HostCrashEvent = z.infer<typeof HostCrashEventSchema>;

// How far back the Windows side reports, and how many: a heartbeat answer stays small, and a day covers the reboot.
export const HOST_CRASH_LOOKBACK_MS = 24 * 60 * 60_000;
export const HOST_CRASHES_MAX = 20;

// The heartbeat's answer. `memory` and `crashes` are absent from an agent older than them and from every side but Windows
// (above); an older daemon reads the `ok` and nothing else.
export const DevicePingSchema = z.object({
    ok: z.literal(true),
    memory: HostMemorySchema.optional(),
    crashes: z.array(HostCrashEventSchema).max(HOST_CRASHES_MAX).optional(),
    // From a computer that hosts CI runners alone: the disk they fill, and what keeps it (./ci-disk.ts).
    ciDisk: CiDiskSchema.optional(),
});

const GIB = 1024 ** 3;

/* WHEN A HOST COUNTS AS SHORT OF MEMORY: under 1.5 GiB available or under a tenth of its memory, whichever is more.
   One line both sides read: below it the Windows side's agent gives the WSL VM's file cache back to Windows
   (environments/wsl-cache-drop.ts in @intentic/machine), and the sandbox holds back heavy work that would take the host
   below it, or below 4 GiB on a machine where a tenth is more (hostWorkReserveBytes). Windows' memory manager trims working sets and pages hard well before it reaches zero: rog froze with 1.1 GB
   left, so the floor sits above that. A tenth scales it with the machine, where one browser or a game can take a few
   gigabytes in a second and 1.5 GiB of a 64 GiB machine is no margin at all. */
export const HOST_LOW_FLOOR_BYTES = 1.5 * GIB;
const HOST_LOW_SHARE = 0.1;
export const hostMemoryLowBytes = (totalBytes: number): number => Math.max(HOST_LOW_FLOOR_BYTES, HOST_LOW_SHARE * totalBytes);

/* WHAT HEAVY WORK LEAVES THE HOST: the low line, never more than 4 GiB (2026-12-25, the overnight audit). On rog, 63.4 GiB,
   a tenth is 6.3, and Windows had a median 6.8 available while heavy work waited: 6,400 of those waits, 99.5 hours in four
   days, more than all its other reasons together. Replayed on those records, a 4 GiB line ends 51 of the 99.5 hours. It
   leaves over three times the 1.1 GB at which rog froze, and the agent still gives the VM's cache back from the low line
   above it, so on a big machine Windows gets memory back before any work has to wait. (2026-12-26) The memory gate itself
   now starts work down to 2.5 GiB where this line is higher (@intentic/constants heavy/host-short.mjs); choosing a machine
   for work, and asking it for memory back, keep this one. */
const HOST_WORK_RESERVE_MAX_BYTES = 4 * GIB;
export const hostWorkReserveBytes = (totalBytes: number): number => Math.min(HOST_WORK_RESERVE_MAX_BYTES, hostMemoryLowBytes(totalBytes));

// Optional device capabilities gate calls to older agents: never send an operation unless its advertised feature permits it.
// set-shape, rollback-to, background-prepare and sleep depend on ic support; keyring also requires a local installation.
// reshape-later protects legacy deferred reshapes from becoming immediate; project-delivery otherwise waits for Bring back.
// reachable-ways-back means rollbackTargets excludes unrecoverable builds. Other features gate the procedures named below.
export const DeviceFeatureSchema = z.enum([
    "reshape-later",
    "set-shape",
    "rollback-to",
    "loopback-catch",
    "background-prepare",
    "project-delivery",
    "programs",
    "keyring",
    "sleep",
    "reachable-ways-back",
    // (2026-10-27) The `set-egress` op and the `egress` field on its sandbox rows: an ic with `ic sandbox egress`.
    "egress",
    // (2026-11-10) `dialLoopback` with a `host`: the agent dials a host on its own network, not only its loopback
    // (`devices reach <device> <host>:<port>`, a network disk reached through a computer).
    "reach-network",
    // (2026-11-11) The `move-prepare`, `move-out` and `move-in` ops: an agent that has them driving an ic that says
    // `sandbox-move` (`ic sandbox move-out` / `move-in`), so a sandbox can be carried to another of the owner's computers.
    "sandbox-move",
    // (2026-12-01) The move's stream on hkem/1 (X25519 + ML-KEM-1024, ic's ICMOVE2), the only one an ic that says it
    // speaks: a move goes ahead only when both computers advertise this beside `sandbox-move` (the daemon's move-gate.ts).
    "sandbox-move-pq",
    // (2026-12-09) The warm move: the source copies every volume while the sandbox still runs and stops it only for the
    // changes since (minutes offline become seconds), `whenIdle` holds that stop until no turn is running, and a target
    // still keeping this sandbox's `.moved` copy from an earlier move takes only what changed since (moving back). Used
    // only when both computers advertise it; otherwise the move is the cold one, offline for the whole copy.
    "sandbox-move-warm",
    // (2026-11-17) `copyFile`: a file or a folder copied to or from a path the agent names (`devices copy`), held to the
    // folders and the write switch the file tools are.
    "file-copy",
    // (2026-11-19) `list_stacks`, `stack_action`, `stack_logs` and `deploy_stack`: Docker compose stacks on the machine,
    // read, driven and deployed to from the Deployments board (schemas/device-stacks.ts).
    "stacks",
    // (2026-11-20) `remoteStart` and `remoteStop`: people's remote desktop and terminals on this computer, served by
    // intentic-remoted, which the agent starts and keeps (schemas/device-remote.ts). Advertised only where a remoted can
    // exist here: a release built for this platform, or one already beside the agent.
    "remote",
    // (2026-11-20) `remoteStart` takes `iceServers`, which the agent writes into each uplink of remoted.json for remoted's
    // own STUN gathering. Without it the daemon leaves them out: the input schema is strict.
    "remote-ice",
    // (2026-11-20) `remoteService`: remoted's Windows service for the lock screen and administrator prompts, read,
    // installed and removed (schemas/device-remote.ts). Advertised by a Windows agent that advertises `remote`.
    "remote-service",
    // (2026-11-22) The `power-stay-on` agent op: the power settings that would sleep this computer through scheduled work
    // (`DeviceFacts.power`), changed on mains power by `intentic-machine power stay-on`. Advertised where the agent can
    // change them itself, which is Windows' native side.
    "power",
    // (2026-11-23) run_command's `admin`: the command run as the signed-in person's administrator, with no UAC prompt,
    // through intentic-remoted's Windows service, under the card's "Run commands as administrator" switch. Advertised by
    // a Windows agent that advertises `remote-service`; an agent without it would drop the field and run the command
    // unelevated, so the daemon refuses `admin` to it rather than forward it.
    "admin-run",
    // (2026-11-24) `ci_runners`, `ci_runner_action`, `ci_runner_logs`, `ci_runner_register` and `ci_runner_remove`: the
    // self-hosted GitHub Actions runners on this computer, read and driven from the Pipelines view
    // (schemas/ci-fleet.ts). Advertised by a Linux agent: the runners are systemd units.
    "ci-runners",
    // (2026-11-25) `deploy_stack`'s managed fields (schemas/device-stacks.ts DeployStackToolArgsSchema): a daemon-rendered
    // `.env`, `images` mode (pull, never build), registry logins kept in the stack's own docker config, pre/post-deploy
    // hooks, a health wait, image pins and adopting a stopped project; and every stack recording the sandbox that
    // deployed it, with ops, logs and deploys from any other sandbox refused (stack-grants.ts, and the Deployments extension that owns managed stacks). An agent without it
    // rejects those fields, so the daemon sends them only to one that advertises this.
    "stacks-managed",
    // (2026-11-25) `host_stats`: disk free under Docker's root and the stacks folder, memory and load, for the deploys
    // monitor's low-disk and low-memory alerts (HostStatsSchema in schemas/device-stacks.ts).
    "host-stats",
    // (2026-11-26) The `wsl-memory` agent op: `memory=` in this PC's `.wslconfig` rewritten to the size the owner approved
    // on a card (`DeviceFacts.wslMemory`), by `intentic-machine wsl-memory apply`. Advertised by Windows' own side.
    "wsl-memory",
    // (2026-11-27) The `update-pause` and `before-sign-in` agent ops, the two answers to Windows Update restarting the PC at
    // night (host-power.ts, `update-restart`): Windows Update paused until after work booked here, and Windows' boot task
    // that starts the agent, and with it intentic's engine and its sandboxes, before anyone signs in. Advertised by
    // Windows' own side.
    "power-restart",
    // (2026-12-01) The computer's sound, heard by this sandbox: intentic-remoted serves `GET /audio/sources` and `GET
    // /audio/stream` on the uplink, held to the card's "Hear what this computer plays" and "Hear its microphone" switches
    // (schemas/device-audio.ts). Advertised by an agent whose remoted has a capture backend on this platform.
    "audio",
    // (2026-12-02) The computer's cameras, seen and driven by this sandbox: intentic-remoted serves `/camera/list`,
    // `/camera/stream`, `/camera/snapshot` and `/camera/controls` on the uplink, held to the card's "See through its
    // cameras" switch (schemas/device-camera.ts). Advertised by an agent whose remoted has a camera backend here.
    "camera",
    // (2026-12-06) `DeviceFacts.reach` and the `reachPlan` and `reachFix` procedures (schemas/host-reach.ts): the settings
    // that decide whether a person away can still reach this computer, read and changed. Advertised by the environment
    // that owns those settings (Windows' native side, a Linux host).
    "reach",
    // (2026-12-09) The `apply` op: an approved environment put into the running sandbox without a restart (`ic sandbox
    // apply <slug> <hash>`), advertised when the ic the agent drives says it (_hosts/ic/src/sandbox/live_apply).
    "live-apply",
    // (2026-12-27) That apply keeps the programs installed in the sandbox since it was made, and waits for one being
    // installed, so an app can be installed beside it. A device without the word loses them from dpkg's list.
    "live-apply-packages",
    // (2026-12-15) The backup ops onto a drive (`backup-to`, `backups-in`, `backup-kit`, `backup-kit-open`,
    // `set-daily-backups`) and `lastBackup` on sandbox rows: an ic that says it (ic's sandbox/backup_drive.blood).
    "backup-drive",
    // (2026-12-15) `restore-create`: a sandbox made from the definition its backup carries, as itself.
    "restore-create",
    // (2026-12-15) `backup-delete`: the backups a computer keeps of a sandbox on its own disk deleted, and
    // `backupBytes` on sandbox rows, what they take there.
    "backup-delete",
    // (2026-12-31) Seven daily and four weekly backups kept instead of one, a weekly check and restore test, a copy outside
    // the computer, and a restore from any of them (schemas/device-backups.ts, `backups` on sandbox rows).
    "backup-generations",
    // (2026-12-31) The `second` op: a step of naming a second computer for a sandbox (schemas/second-host.ts), and the round
    // in which that computer asks whether to take it over. Advertised when the ic the agent drives says it.
    "second-computer",
    // The stack_inspect tool reads service stats, compose files, environment names and container files and changes.
    "stacks-inspect",
    // (2026-12-21) `installed_apps`, `launch_app`, `install_app`, `uninstall_app`, `app_job` and `cancel_app_job`: the
    // programs with a window on this computer, listed, opened on its screen, and installed and removed with its own
    // package manager (schemas/device-apps.ts), for the Apps view's dock and Get apps. Advertised where the agent reads
    // them: Windows, Linux and macOS.
    "apps",
    // (2026-12-31) `install_app_file`: an installer the sandbox sent run on this computer as its own person would open it, its
    // window on their screen. Advertised by Windows (schemas/device-apps.ts DEVICE_INSTALLER_FILES).
    "app-files",
    // (2026-12-21) The ic the agent drives says what it does as events (`INTENTIC_EVENTS`, _hosts/ic/ic-client), so a
    // flow's lines carry an `event` beside their text. Nothing waits on it: an older ic's lines are read as text.
    "events",
    // (2026-12-26) `roomLedger`: the memory the sandboxes on this computer's memory pools hold for work their gates
    // admitted, kept here and judged one claim at a time (schemas/room-ledger.ts).
    "room-ledger",
    // (2026-12-26) `phoneLease`: whose turn it is at a phone attached to this computer, between sandboxes.
    "phone-lease",
    // (2026-12-28) `listFolder` and `findFiles`: the folders this computer allows, looked through by a person in the editor
    // (schemas/computer-files.ts), and `get-open` with a `from`, a file read from the middle as a player asks for it.
    "file-browse",
    // (2026-12-31) `stackOperation`: a stack's deploy handed over whole, recorded before anything is touched, carried out,
    // undone on failure and kept until collected, across restarts of the sandbox, the agent and the computer
    // (schemas/device-stacks.ts StackOperationAskSchema). An agent without it is deployed to with `deploy_stack`, as before.
    "stacks-operations",
]);
export type DeviceFeature = z.infer<typeof DeviceFeatureSchema>;
export const DEVICE_FEATURE_RESHAPE_LATER: DeviceFeature = "reshape-later";
export const DEVICE_FEATURE_SET_SHAPE: DeviceFeature = "set-shape";
export const DEVICE_FEATURE_ROLLBACK_TO: DeviceFeature = "rollback-to";
export const DEVICE_FEATURE_LOOPBACK_CATCH: DeviceFeature = "loopback-catch";
export const DEVICE_FEATURE_BACKGROUND_PREPARE: DeviceFeature = "background-prepare";
export const DEVICE_FEATURE_PROJECT_DELIVERY: DeviceFeature = "project-delivery";
export const DEVICE_FEATURE_PROGRAMS: DeviceFeature = "programs";
export const DEVICE_FEATURE_KEYRING: DeviceFeature = "keyring";
export const DEVICE_FEATURE_SLEEP: DeviceFeature = "sleep";
export const DEVICE_FEATURE_EGRESS: DeviceFeature = "egress";
export const DEVICE_FEATURE_REACHABLE_WAYS_BACK: DeviceFeature = "reachable-ways-back";
export const DEVICE_FEATURE_REACH_NETWORK: DeviceFeature = "reach-network";
export const DEVICE_FEATURE_SANDBOX_MOVE: DeviceFeature = "sandbox-move";
export const DEVICE_FEATURE_SANDBOX_MOVE_PQ: DeviceFeature = "sandbox-move-pq";
export const DEVICE_FEATURE_SANDBOX_MOVE_WARM: DeviceFeature = "sandbox-move-warm";
export const DEVICE_FEATURE_SECOND_COMPUTER: DeviceFeature = "second-computer";
export const DEVICE_FEATURE_FILE_COPY: DeviceFeature = "file-copy";
export const DEVICE_FEATURE_STACKS: DeviceFeature = "stacks";
export const DEVICE_FEATURE_CI_RUNNERS: DeviceFeature = "ci-runners";
export const DEVICE_FEATURE_REMOTE: DeviceFeature = "remote";
export const DEVICE_FEATURE_REMOTE_ICE: DeviceFeature = "remote-ice";
export const DEVICE_FEATURE_REMOTE_SERVICE: DeviceFeature = "remote-service";
export const DEVICE_FEATURE_POWER: DeviceFeature = "power";
export const DEVICE_FEATURE_ADMIN_RUN: DeviceFeature = "admin-run";
export const DEVICE_FEATURE_STACKS_MANAGED: DeviceFeature = "stacks-managed";
export const DEVICE_FEATURE_STACKS_INSPECT: DeviceFeature = "stacks-inspect";
export const DEVICE_FEATURE_STACKS_OPERATIONS: DeviceFeature = "stacks-operations";
export const DEVICE_FEATURE_HOST_STATS: DeviceFeature = "host-stats";
export const DEVICE_FEATURE_WSL_MEMORY: DeviceFeature = "wsl-memory";
export const DEVICE_FEATURE_POWER_RESTART: DeviceFeature = "power-restart";
export const DEVICE_FEATURE_AUDIO: DeviceFeature = "audio";
export const DEVICE_FEATURE_CAMERA: DeviceFeature = "camera";
export const DEVICE_FEATURE_REACH: DeviceFeature = "reach";
export const DEVICE_FEATURE_LIVE_APPLY: DeviceFeature = "live-apply";
export const DEVICE_FEATURE_LIVE_APPLY_PACKAGES: DeviceFeature = "live-apply-packages";
export const DEVICE_FEATURE_APPS: DeviceFeature = "apps";
export const DEVICE_FEATURE_APP_FILES: DeviceFeature = "app-files";
export const DEVICE_FEATURE_ROOM_LEDGER: DeviceFeature = "room-ledger";
export const DEVICE_FEATURE_PHONE_LEASE: DeviceFeature = "phone-lease";
export const DEVICE_FEATURE_FILE_BROWSE: DeviceFeature = "file-browse";
// What `ic features --json` answers (_hosts/ic/src/features.blood, golden/ic-features.json): the optional ops that ic
// implements, as strings, since a newer ic's word means nothing to an older agent.
export const IcFeaturesAnswerSchema = z.object({ features: z.array(z.string()) });

// The features an agent advertised that this build knows; an unknown one is a newer agent's and means nothing here.
export const deviceFeatures = (facts: Pick<DeviceFacts, "features"> | undefined): DeviceFeature[] =>
    (facts?.features ?? []).flatMap((feature) => {
        const known = DeviceFeatureSchema.safeParse(feature);
        return known.success ? [known.data] : [];
    });
export const deviceSupports = (facts: Pick<DeviceFacts, "features"> | undefined, feature: DeviceFeature): boolean => deviceFeatures(facts).includes(feature);

// The distro `ic engine install` imports to run Intentic's own Docker engine (ic's engine::DISTRO).
export const WSL_ENGINE_DISTRO = "intentic-engine";

// Distros that are an engine's, not the user's: Docker Desktop's two and Intentic's own. `wsl -l -q` lists them like any
// other, and none ever runs an agent or holds a checkout. Leaving the engine's out of this set made a PC with one distro
// of its own read as having two, so its Windows side refused to cross into the one holding the dev checkout and
// "Rebuild from checkout" fell back to its copyable command whenever the distro's own door was slow (2026-11-07).
export const WSL_SYSTEM_DISTROS: ReadonlySet<string> = new Set(["docker-desktop", "docker-desktop-data", WSL_ENGINE_DISTRO]);

// The distros a Windows side lists that are the user's own: the only ones any screen offers, crosses into or boots.
export const userDistrosOf = (facts: Pick<DeviceFacts, "wslDistros"> | undefined): string[] =>
    (facts?.wslDistros ?? []).filter((distro) => !WSL_SYSTEM_DISTROS.has(distro));

// One folder, two names. Windows sees a distro's files under a UNC share and a distro sees the Windows drives under
// /mnt, so a path handed across the boundary is translated here rather than by hand at every call site.
export const wslPathOf = (windowsPath: string): string | undefined => {
    const drive = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath);
    return drive === null ? undefined : `/mnt/${drive[1]?.toLowerCase()}/${(drive[2] ?? "").replaceAll("\\", "/")}`.replace(/\/$/, "");
};
export const windowsPathOf = (distro: string, linuxPath: string): string => `\\\\wsl.localhost\\${distro}${linuxPath.replaceAll("/", "\\")}`;

// ONE CARD IS ONE COMPUTER, AND EACH OS INSTALL ON IT IS A CONNECTION OF THAT CARD. A PC's Windows side and every WSL
// distro on it hold their own agent — mutagen has to watch the filesystem it syncs, and a distro's login shell is its
// own — but the owner connected a computer, not a shell, so the grant, the row and the tools are the machine's.
export const HOST_NATIVE_ENVIRONMENT = "native";

// What a device card's status says of a machine that is paired and holds no socket right now (the device handler's
// `awayHint`, beside a `pending` state). Shared so the editor can read it as offline, which waits on the machine, rather
// than as a setup to finish, which a fresh pairing would: a machine whose sandbox had restarted read "needs setup" with a
// Connect button beside it (2026-11-17).
export const DEVICE_AWAY_DETAIL = "the device is offline";

// Which environment a machine is describing when it connects: the distro by the name WSL registered (what `wsl -l -q`
// prints and `in: "wsl:<name>"` takes), or the metal. Facts arrive at connect and no scope withholds them, so this is
// always answerable — unlike `environmentOf` (devices.ts), which weighs a report too and may hold no evidence at all.
export const environmentKeyOf = (facts: Pick<DeviceFacts, "wsl">): string =>
    facts.wsl === undefined ? HOST_NATIVE_ENVIRONMENT : `wsl:${facts.wsl.distro}`;

// A CONNECTION'S KEY, spelled and read in exactly one place. The key is what the hub, a device RPC and a page's row
// address a connection by: the native environment's key IS the card id, and a sibling hangs off it as
// `<card>::wsl:<distro>` (`::` cannot collide with the single colon in an environment key). What a connection IS —
// its card, its environment, its computer — is the enrollment's own record (a host enrollment says all three, and a
// device row carries `card`), so the parser is only for a key with nothing beside it: the key the owner asks to pair,
// an enrollment written before records said, a row from a daemon older than `card`. A rename relabels the record and
// the key follows from the label; the live connection is held under the new key without being cut (PeerHub.rekey).
export interface HostConnection {
    readonly card: string;
    readonly environment: string;
}
const ENVIRONMENT_SEPARATOR = "::";

export const hostConnectionKey = (card: string, environment: string): string =>
    environment === HOST_NATIVE_ENVIRONMENT ? card : `${card}${ENVIRONMENT_SEPARATOR}${environment}`;

export const parseHostConnection = (key: string): HostConnection => {
    const at = key.indexOf(ENVIRONMENT_SEPARATOR);
    return at === -1
        ? { card: key, environment: HOST_NATIVE_ENVIRONMENT }
        : { card: key.slice(0, at), environment: key.slice(at + ENVIRONMENT_SEPARATOR.length) };
};

// One OS install of a machine, as its card knows it. `key` is the environment (`native`, `wsl:archlinux`); everything
// else is what its own agent reported through its own socket, so two environments of one PC never share liveness or a
// version — one side can be asleep, or running a build behind.
export const HostEnvironmentSchema = z.object({
    key: z.string().min(1),
    // The computer this environment's enrollment is on, once its agent has said (never a derived id): what joins it to
    // a sync enrollment and to the other environments of that computer, whether or not it is connected right now.
    machineId: MachineIdSchema.optional(),
    online: z.boolean(),
    version: z.string().optional(),
    lastSeen: z.number().optional(),
    facts: DeviceFactsSchema.optional(),
});
export type HostEnvironment = z.infer<typeof HostEnvironmentSchema>;

// HOW MUCH OF ONE COMPUTER ANSWERS RIGHT NOW (2026-10-20), read off its environments' own sockets: the one answer
// /capabilities, the Devices board and a call's routing give about a machine. `online` while its native side answers
// (the one named after the card, which owns the screen and every tool but `run_command`'s crossing), whatever its
// distros do, since a distro asleep beside a live Windows is the ordinary state of a PC; `partly` while the native side
// does not and another environment does (a call naming that side still reaches it); `offline` while nothing does. Before
// this the card read the native side alone and the board any side, so one PC was offline on one screen and live on the
// next (2026-10-13), and "partly" was worked out twice more. A list with no native side at all (a machine seen only
// through a distro's sync) is online while anything of it answers.
export type MachinePresence =
    | { readonly kind: "online" }
    | { readonly kind: "partly"; readonly awake: readonly string[] }
    | { readonly kind: "offline" };

export const machinePresence = (environments: readonly Pick<HostEnvironment, "key" | "online">[]): MachinePresence => {
    const native = environments.find((environment) => environment.key === HOST_NATIVE_ENVIRONMENT);
    const awake = environments
        .filter((environment) => environment.key !== HOST_NATIVE_ENVIRONMENT && environment.online)
        .map((environment) => environment.key)
        .toSorted();
    if (native?.online === true || (native === undefined && awake.length > 0)) {
        return { kind: "online" };
    }
    return awake.length > 0 ? { kind: "partly", awake } : { kind: "offline" };
};

// An environment by the name a person and `run_command`'s `in` know it by: a distro by its WSL name, the rest by key.
export const environmentName = (key: string): string => (key.startsWith("wsl:") ? key.slice("wsl:".length) : key);

// (2026-12-09) WHAT A COMPUTER SAYS AS IT LEAVES ON PURPOSE: `intentic-machine uninstall` (and `ic uninstall`, which runs
// it) tells every sandbox it is linked to before it unlinks, and `device uninstall` the sandboxes it drops
// (POST /system/hosts/leaving). `removing` is what goes: the agent itself, or only this sandbox's link. `reason` is one
// line on what started it, as the computer said it (INTENTIC_UNINSTALL_BY verbatim when set).
export const HOST_LEFT_REASON_MAX = 500;
export const HostLeftSchema = z.object({
    removing: z.enum(["agent", "link"]),
    reason: z.string().trim().min(1).max(HOST_LEFT_REASON_MAX),
});
export type HostLeft = z.infer<typeof HostLeftSchema>;

// (2026-12-09) A COMPUTER THE OWNER WAS TOLD IS GONE (the daemon's hosts/away/): it said it was leaving (`left`), or it
// stopped holding a socket and stayed away past the grace period. Absent while it is connected and while it has been away
// for less than that; cleared the moment it connects again. `since` is when it went: its leaving message, its socket's
// drop, or the sandbox's restart when it was connected then and never came back.
export const HostAwaySchema = z.object({
    since: z.number(),
    left: HostLeftSchema.optional(),
});
export type HostAway = z.infer<typeof HostAwaySchema>;

export const HostSummarySchema = z.object({
    // The capability id, the machine's name, and the prefix of its tools (mcp__<id>__run_command). On a per-connection
    // row (`hostConnections`) it is that connection's key instead, and `card` names the machine.
    id: z.string(),
    // The card a per-connection row is a connection of: a label on the row, read rather than parsed out of `id`.
    card: z.string().optional(),
    platform: z.string().min(1),
    // Every environment of this machine, native first: what the page draws a row per, and what a command picks from.
    // Never empty — a card that has never connected still has its native environment, offline.
    environments: z.array(HostEnvironmentSchema).min(1),
    // The native environment's own state, restated because every existing reader asks the machine, not a side of it.
    online: z.boolean(),
    // Agent binary version; absent until the machine has connected once.
    version: z.string().optional(),
    // Epoch ms of the last held socket; absent means not since this daemon booted (liveness resets on restart).
    lastSeen: z.number().optional(),
    facts: DeviceFactsSchema.optional(),
    // The card's "Manage sandboxes on this device" switch is on: a container verb sent to this machine (create, start,
    // remove…) is let through rather than refused by the machine. Absent from a daemon older than it.
    manages: z.boolean().optional(),
    // The owner was told this computer is gone (HostAwaySchema): the attention row the editor draws until it is back.
    away: HostAwaySchema.optional(),
    // The owner was told its CI disk is not being kept (./ci-disk.ts): the attention row the editor draws until it is.
    ciDisk: CiDiskTroubleSchema.optional(),
    // What is wrong with the backups it keeps of this sandbox (./backup-trouble.ts), on the computer that runs it alone.
    backups: BackupTroubleSchema.optional(),
});
export type HostSummary = z.infer<typeof HostSummarySchema>;
export const HostsListSchema = z.object({ hosts: z.array(HostSummarySchema) });
