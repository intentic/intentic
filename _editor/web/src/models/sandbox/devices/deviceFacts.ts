import { agentBuildSkew, agentStalled, type Device, type DeviceAgent, deviceDistro, REPORT_QUIET_AFTER_MS, reportQuiet } from "@intentic/sandbox-contract/schemas/devices";
import { isBehind } from "@intentic/sandbox-contract/state/versions";
import { timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type OsMark, osMarkOf } from "@intentic/ui/device-machine";
import { reachAttentionRows } from "./hostReach";

// What a Devices row says about the machine itself, as distinct from what it's doing for this sandbox
// (folders, ports, containers). Every fact comes from the daemon's own row (DeviceSchema), the capability
// card's platform, what the machine announced on connect, and the two agent versions.

// `readAt` throughout is when this reading reached the browser, not the wall clock: every judgement here is about what
// the machine was doing when we last heard from it, so a list nobody has re-read cannot age into a verdict of its own.

// Platform slugs from the capability cards; an unknown slug is shown verbatim rather than as nothing.
const PLATFORM_NAMES: Record<string, string> = { windows: `Windows`, linux: `Linux`, macos: `macOS`, darwin: `macOS` };

// The machine's own name for its OS, with any build/kernel parenthetical stripped (that goes to osTitle). Absent
// until it has connected as a device and described itself. A Mac has no /etc/os-release, so its agent names the kernel
// (`Darwin 24.1.0`); nobody calls their Mac that, so the label says macOS and the title keeps what it said.
const describedOs = (device: Device): string | undefined => {
    const described = device.facts?.os.split(` (`)[0]?.trim();
    if (described !== undefined && /^darwin\b/i.test(described)) {
        return `macOS`;
    }
    // Windows names its vendor first (`Microsoft Windows 11 Home`); the Windows mark beside every label already says
    // whose it is, and the vendor is the word that pushed the line's useful end off the tile. The title keeps it.
    const bare = described?.replace(/^microsoft\s+(?=windows\b)/i, ``);
    return bare === undefined || bare === `` ? undefined : bare;
};

// What the platform slug is worth saying on its own: the last resort, since every machine of an OS answers it
// identically.
export const platformName = (device: Device): string | undefined =>
    device.platform === undefined ? undefined : (PLATFORM_NAMES[device.platform] ?? device.platform);

// The OS label at row length. A WSL distro says so here, in the loudest ink the row has, rather than down in the
// hardware line: WSL hands the distro the Windows machine's hostname, so two rows can arrive named the same, and
// which environment each one is is the whole difference between them. The distro's name outranks the bare platform
// for the same reason — "Linux" is what its neighbour distro would say too, and a sleeping distro that describes
// itself only through its door id (deviceDistro) is exactly the row with a neighbour to be told apart from.
export const osLabel = (device: Device): string | undefined => {
    const distro = deviceDistro(device);
    if (distro === undefined) {
        return describedOs(device) ?? platformName(device);
    }
    const named = describedOs(device) ?? (distro === `` ? undefined : distro) ?? platformName(device);
    return named === undefined ? `WSL` : t(`sandbox.deviceFacts.onWsl`, { os: named });
};

// The full string, when there is more to it than the label shows (a Windows build number, a kernel). Compared
// against the OS alone, so the WSL suffix never makes a machine look like it has more to say than it does.
export const osTitle = (device: Device): string | undefined => (device.facts?.os === describedOs(device) ? undefined : device.facts?.os);

// How this sandbox reaches the device, one tag per open door, with no agent version on either: the version
// belongs to agentChip below, since both doors can share one running binary.
export interface DeviceDoor {
    name: string;
}

export const deviceDoors = (device: Device): DeviceDoor[] => [
    ...(device.sync === undefined
        ? []
        : [{ name: device.sync.mode === `mirror` ? t(`sandbox.deviceFacts.portsOnly`) : t(`sandbox.deviceFacts.desktopSync`) }]),
    // The door every verb on the row travels through; a row with no buttons should show it's missing.
    ...(device.hostId === undefined ? [] : [{ name: t(`sandbox.deviceFacts.commands`) }]),
];

// The agent as one chip: the build serving (what the device's behaviour comes from), the installed build only
// when it differs (an owed restart), falling back to the hello frame's version when there's no report.
export interface AgentChip {
    /** The build serving, or the best-known version; absent only when no door said anything. */
    version?: string;
    /** The build on disk, only when the loop serves a different one (an owed restart). */
    installed?: string;
    /** The published release this one is behind. */
    available?: string;
}

// Falling order of what actually tells the reader something: build serving, then on disk, then the hello
// frame's announced version.
const agentVersionOf = (agent: DeviceAgent | undefined, announced: string | undefined): string | undefined =>
    agent?.build ?? agent?.installed ?? announced;

export const agentChip = (device: Device, latest?: string): AgentChip | undefined => {
    const agent = device.report?.agent;
    const version = agentVersionOf(agent, device.agentVersion);
    if (version === undefined) {
        return undefined;
    }
    // Judged against the installed build, since that's what an update replaces; current-on-disk but behind on the
    // loop needs a restart, not a download.
    // Stated only when running and installed differ, so it isn't printed twice; an unstamped loop is handled by
    // the Agent block's own restart button instead.
    const skew = agent === undefined ? undefined : agentBuildSkew(agent);
    const differs = skew !== undefined && skew.running !== undefined;
    const behind = agent?.installed ?? version;
    return {
        version,
        ...(differs ? { installed: skew.installed } : {}),
        ...(isBehind(behind, latest) && latest !== undefined ? { available: latest } : {}),
    };
};

// Window before an enrolled device's sync counts as stopped. The daemon refreshes seenAt at most once a minute
// while the agent polls every 5s, so a live machine stays well inside it.
const SYNC_STALE_MS = 5 * 60 * 1000;

// An enrollment that has never checked in also counts as stopped: indistinguishable from a working one on
// every other signal the row has.
export const syncStopped = (device: Device, readAt: number): boolean =>
    device.sync !== undefined && (device.sync.seenAt === undefined || readAt - device.sync.seenAt > SYNC_STALE_MS);

// The one line a folded row carries about its enrollment: which half it holds, and whether it's still active.
// Silent when there is no enrollment.
export const syncNote = (device: Device, readAt: number): string | undefined => {
    if (device.sync === undefined) {
        return undefined;
    }
    const mirror = device.sync.mode === `mirror`;
    if (!syncStopped(device, readAt)) {
        return mirror ? t(`sandbox.deviceFacts.mirroringPorts`) : t(`sandbox.deviceFacts.syncingFilesPorts`);
    }
    if (device.sync.seenAt === undefined) {
        return mirror ? t(`sandbox.deviceFacts.mirrorNeverCheckedIn`) : t(`sandbox.deviceFacts.syncNeverCheckedIn`);
    }
    return mirror ? t(`sandbox.deviceFacts.mirrorStopped`) : t(`sandbox.deviceFacts.syncStopped`);
};

// Judged on the installed build, since that's what an update downloads over; a stale-loop-only device needs
// agentBuildSkew's restart instead.
export const agentBehind = (device: Device, latest?: string): boolean => isBehind(device.report?.agent.installed, latest);

// Whether the machine had gone quiet by the time this reading reached us: how long it had left the daemon's asks
// unanswered (`silentFor`), never how old the daemon's held copy was, which counted the wait between asks and any skew
// between its clock and ours and put "gone quiet" on healthy machines every other poll (2026-12-16). From an older
// daemon, the report's age, read against the reading rather than the clock, so a cached list says what it said.
export const deviceQuiet = (device: Device, readAt: number): boolean =>
    device.report !== undefined &&
    (device.silentFor === undefined ? reportQuiet(device.report, readAt) : device.silentFor > REPORT_QUIET_AFTER_MS);

// How long a socket that has just dropped reads as a machine coming back rather than one that is away. Restarting
// the agent is what Update agent, Restart agent and every CLI action that reloads its config do, and a fresh loop
// redials on its one-second backoff floor: inside this window the alarm would be wrong nearly every time it fired.
const RECONNECT_GRACE_MS = 15_000;

// A connection dropped moments ago, which is a different state from asleep and wants no sentence of its own.
// `lastSeen` is stamped at the drop (the daemon's peer hub), so this ages the silence rather than the reading; a
// machine that has never connected carries none and is never covered. `online` is read too, since a machine that
// holds its socket while refusing to describe itself is unreachable in a way no waiting fixes.
export const deviceReconnecting = (device: Device, readAt: number): boolean =>
    device.online !== true && device.gap === `offline` && device.lastSeen !== undefined && readAt - device.lastSeen < RECONNECT_GRACE_MS;

// Same rule the terminal uses (agentStalled), so a row and `intentic-machine status` cannot disagree. Judged on the
// machine's own clock, which stamps both the tick and the capture: an old reading of a healthy loop is old, not dead.
export const agentHalted = (device: Device): boolean =>
    device.report !== undefined && agentStalled(device.report.agent, device.report.capturedAt);

/** What has stopped on the machine itself: its desktop sync, or its agent. Said on the side's own panel rather than as one
 *  of its concerns (deviceAttention.ts), so a list of errands has to ask for these by name. */
export const stoppedWarnings = (device: Device, readAt: number): readonly string[] => {
    const warnings: string[] = [];
    // An unused enrollment reads as healthy everywhere else, so it has to warn here.
    const note = syncNote(device, readAt);
    if (note !== undefined && syncStopped(device, readAt)) {
        warnings.push(note);
    }
    // A dead loop leaves every fact beneath it reading as it did the moment before; said once, here.
    if (device.report !== undefined && (!device.report.agent.running || agentHalted(device))) {
        warnings.push(t(`sandbox.deviceFacts.agentStopped`));
    }
    return warnings;
};

// What is wrong with the machine itself, as distinct from what is wrong with one of its sandboxes: a board
// card states these under the sandbox lines, which carry their own.
export const machineWarnings = (device: Device, readAt: number): readonly string[] => {
    const warnings = [...stoppedWarnings(device, readAt)];
    const [reach] = reachAttentionRows(device);
    if (reach !== undefined) {
        warnings.push(reach.text || reach.title);
    }
    return warnings;
};

// What the board's band says about one side: its faults, then why it reads amber where they have no line for it (a
// switch that is off, an agent that never reported, a report gone stale), so no amber dot goes unexplained. A
// stale report beside a stopped agent is the same errand, said once; an asleep side is grey and needs no reason.
export const sideWarnings = (device: Device, readAt: number): readonly string[] => {
    const own = machineWarnings(device, readAt);
    if (device.gap === `scope-off`) {
        return [...own, t(`sandbox.deviceFacts.runCommandsOff`)];
    }
    if (device.gap === `unreported`) {
        return [...own, t(`sandbox.deviceFacts.neverReported`)];
    }
    return device.gap === undefined && own.length === 0 && deviceQuiet(device, readAt) ? [t(`sandbox.deviceRows.stateQuiet`)] : own;
};

// Only shown when offline: noise on a live row, the most useful fact on one that isn't.
export const lastSeenNote = (device: Device): string | undefined =>
    device.online === false && device.lastSeen !== undefined ? t(`sandbox.deviceFacts.lastSeen`, { ago: timeAgo(device.lastSeen) }) : undefined;

// Why a device's sandboxes have no buttons: desktop sync alone never reports containers, and even a connected
// device needs the sandbox switches granted. Two distinct gaps: no device connection, or one without the grant.

// Cards that connect a device, keyed by platform slug; a platform with no card still gets the sentence, no button.
const HOST_CARD: Record<string, string> = { windows: `windows`, linux: `linux` };

export const hostEntry = (platform: string | undefined): string | undefined => (platform === undefined ? undefined : HOST_CARD[platform]);

// What stands between a row and its buttons. `card` is optional throughout: a Mac has no card, and an
// unrecognised platform still has a switch to describe with no link to build.
export type ManageBlock =
    // No device connection at all; the row can never show a container until one exists.
    | { readonly kind: `connect`; readonly card?: string | undefined }
    // Connected as a device but not holding a socket right now (asleep, no network, agent down): the row where
    // files sync perfectly yet no verb works, since every verb needs this door.
    | { readonly kind: `offline`; readonly connection: string; readonly card?: string | undefined }
    // Connected, but "Manage sandboxes on this device" is off, so every verb here would be refused.
    | { readonly kind: `sandboxes-off`; readonly connection: string; readonly card?: string | undefined };

// Capability config as the owner set it; the switch defaults off, so a freshly connected device lists
// containers but refuses every button.
export type DeviceScopes = Readonly<Record<string, string | number | boolean>>;

// The card an existing connection came from (host cards pin their id into `platform`), falling back to the
// row's own platform.
const cardOf = (device: Device, scopes: DeviceScopes | undefined): string | undefined => {
    const pinned = scopes?.[`platform`];
    return typeof pinned === `string` && pinned !== `` ? pinned : hostEntry(device.platform);
};

// Whether this row has anything whose buttons are worth explaining: a description of the machine, a container list,
// or both. A machine that answered neither already says so in its own gap sentence.
const described = (device: Device): boolean => device.report !== undefined || device.sandboxes !== undefined;

// A machine reached by desktop sync alone: no switch would give it buttons, only a device connection would. Silent
// unless the row has something to explain — an unreported device's row already says it's enrolled and quiet.
const connectBlock = (device: Device): ManageBlock | undefined => {
    if (!described(device)) {
        return undefined;
    }
    const card = hostEntry(device.platform);
    return { kind: `connect`, ...(card === undefined ? {} : { card }) };
};

export const manageBlock = (device: Device, scopes: DeviceScopes | undefined): ManageBlock | undefined => {
    if (device.hostId === undefined) {
        return connectBlock(device);
    }
    const card = cardOf(device, scopes);
    // The card's own form, which is the machine's: an environment of it has no settings page of its own to open.
    const link = { connection: device.card ?? device.hostId, ...(card === undefined ? {} : { card }) };
    // The device door can be shut while the sync door stays open. Suppressed when the row's own `gap` already
    // explains the silence.
    if (device.online !== true) {
        return device.gap === undefined ? { kind: `offline`, ...link } : undefined;
    }
    // A machine that described nothing already says so; its switches may well be on regardless. One that listed its
    // containers is a different case: those rows have buttons, so what gates them is still worth a sentence.
    if (device.gap !== undefined && !described(device)) {
        return undefined;
    }
    return scopes?.[`sandboxes`] === `on` ? undefined : { kind: `sandboxes-off`, ...link };
};

// THE MARK A SCREEN DRAWS FOR AN ENVIRONMENT: the OS it is, as the glyph people recognise it by, in that OS's own
// colour (the kit's table, which the desktop app's Devices view draws its own computer with). A distro outranks its
// platform (a distro says it is Linux, and which Linux is the point on a PC holding two); the platform covers a machine
// that has not described itself; neither leaves the monitor.
export const osMark = (device: Device): OsMark => {
    const distro = deviceDistro(device);
    // A distro that names no Linux anyone draws is still a Linux, which is the one thing its platform slug cannot
    // say: WSL reports a distro's platform as the Windows side's.
    return osMarkOf([distro, device.facts?.intenticOs?.name, device.facts?.os], { linux: distro !== undefined, platform: device.platform });
};
