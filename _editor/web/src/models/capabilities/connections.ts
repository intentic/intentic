import { capabilityEffects } from "@intentic/capability-catalog";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { CapabilityKind, CapabilityState, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    DEVICE_AWAY_DETAIL,
    environmentName,
    type HostSummary,
    machinePresence,
    type MachinePresence,
} from "@intentic/sandbox-contract/schemas/hosts";
import type { NetdiskLink } from "@intentic/sandbox-contract/schemas/netdisk";
import type { PhoneFacts } from "@intentic/sandbox-contract/schemas/phone";
import type { VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { type GrantChip, grantList, phoneGrantChips } from "./grants";

// WHAT A CONNECTION IS (2026-12-19): an account, a service, a machine or a sandbox the owner connected. Every record the
// daemon keeps is a capability (`{ id, kind, config }`), but two kinds are not connections: the git installs, an
// intentic extension and a Claude plugin, are extensions (Sandbox ▸ Extensions). The Connections page lists the rest, and the Overview counts the same.
const EXTENSION_KINDS: ReadonlySet<CapabilityKind> = new Set([`extension`, `plugin`]);

/** Whether records of this kind are extensions installed from git: an intentic extension, or a Claude plugin. */
export const isExtensionKind = (kind: CapabilityKind): boolean => EXTENSION_KINDS.has(kind);

/** Whether records of this kind are connections: listed and counted on the Connections page. */
export const isConnection = (kind: CapabilityKind): boolean => !isExtensionKind(kind);

// A live connection read the way its owner reads it: both the Connected slice and a tile's own list read state
// through here, so a Reddit account can't be "needs sign-in" in one and "pending" in the other.

// A browser goes pending on one of two things leading to opposite places: Chromium isn't installed (rebuild,
// another screen) or it is and nobody's signed in (login window, right here). The daemon tells them apart by the
// word "rebuild" in the detail.
export const awaitingLogin = (instance: CapabilitySummary): boolean =>
    instance.status.state === `pending` && !String(instance.status.detail ?? ``).includes(`rebuild`);

// The one unfinished step a row can't offer itself: login and pairing are already buttons on the row, so only a
// rebuild (which happens on the Sandbox screen) still needs a link. A function, not a `v-if`, so a signed-in-needed
// reader is never sent to /sandbox by mistake.
// A peer (a computer, a browser, a phone) pends on its pairing, which its row offers.
export const rebuildStep = (kind: CapabilityKind | undefined, instance: CapabilitySummary): boolean =>
    instance.status.state === `pending` && traitsOf(kind ?? ``)?.peer === undefined && !awaitingLogin(instance);

// What identifies a connection, in the order a person would say it. `provider`/`platform` are excluded since the
// row already names the tile; secrets never reach here (the daemon strips them). `purpose` sits last, the widest
// and least identifying fact, though often the only one an identity-filed account has.
const CONNECTION_FACTS = [
    `host`,
    `server`,
    `url`,
    `account`,
    `email`,
    `username`,
    `identity`,
    `org`,
    `guild`,
    `database`,
    `user`,
    `path`,
    `purpose`,
] as const;

// Two facts at most. A row is a line, and the third fact is the one that pushes the state badge off the end of it.
export const connectionFacts = (instance: CapabilitySummary): string =>
    CONNECTION_FACTS.map((key) => instance.config[key])
        .filter((value): value is string => typeof value === `string` && value.trim() !== ``)
        .slice(0, 2)
        .join(` · `);

// Whose a connection is, or where, in one short fact. Never the purpose, which is a sentence; and nothing when the
// connection's own name already says it (`reddit-brand2` of `brand2`).
export const connectionTell = (instance: CapabilitySummary): string | undefined => {
    const fact = CONNECTION_FACTS.filter((key) => key !== `purpose`)
        .map((key) => instance.config[key])
        .find((value): value is string => typeof value === `string` && value.trim() !== ``);
    return fact === undefined || instance.id.includes(fact) ? undefined : fact;
};

// A connected VPN's live facts: assigned address and routes; undefined while down, since the row's status already
// says that.
export const vpnFacts = (id: string, links: readonly VpnLink[]): string | undefined => {
    const link = links.find((candidate) => candidate.id === id);
    if (link === undefined || link.state !== `connected`) {
        return undefined;
    }
    return [link.address, link.routes.includes(`0.0.0.0/0`) ? t(`capabilities.words.allTraffic`) : link.routes.join(`, `)]
        .filter((fact) => fact !== undefined && fact !== ``)
        .join(` · `);
};

// A mounted disk's live facts: where it is, whether it takes writes as the kernel has it, and the computer it is reached
// through when it is; undefined while unmounted, since the row's status already says that.
export const netdiskFacts = (id: string, links: readonly NetdiskLink[]): string | undefined => {
    const link = links.find((candidate) => candidate.id === id);
    if (link === undefined || link.state !== `mounted`) {
        return undefined;
    }
    const facts = [link.mountPoint, link.writable === true ? t(`common.netdiskMounts.readWrite`) : t(`common.netdiskMounts.readOnly`)];
    if (link.via !== undefined) {
        facts.push(t(`common.netdiskMounts.through`, { device: link.via }));
    }
    return facts.join(` · `);
};

export interface ConnectionState {
    /** The state in the reader's words, which is not the daemon's word for it. */
    readonly label: string;
    readonly tone: StatusVariant;
    /** Where it sorts: what is unfinished or broken rises above what is merely working. */
    readonly rank: number;
    /** What the row says under itself instead of the daemon's own status detail, where the roster knows better. */
    readonly note?: string;
    /** The label names no particular step, so a line holding one more fact gives the daemon's reason rather than who it is. */
    readonly vague?: boolean;
    /** It is moving by itself: drawn as under way, never as something to do. */
    readonly busy?: boolean;
}

// State in the reader's words, since the daemon's active/pending/error/inactive answers the wrong question (whether
// there's still something to do, not what to call it). Rank follows the same judgement: unfinished or broken sorts
// above merely working.
const connectionStates = (): Readonly<Record<CapabilityState, ConnectionState>> => ({
    error: { label: t(`capabilities.connections.stateError`), tone: `danger`, rank: 0, vague: true },
    pending: { label: t(`capabilities.connections.needsSetup`), tone: `warning`, rank: 1, vague: true },
    inactive: { label: t(`capabilities.connections.stateOff`), tone: `neutral`, rank: 2 },
    active: { label: t(`capabilities.connections.stateReady`), tone: `success`, rank: 3 },
});

// Built when read, so the label follows the language picked after boot.
const needsSignIn = (): ConnectionState => ({ label: t(`capabilities.connections.needsSignIn`), tone: `warning`, rank: 1 });
// The two setups with a name of their own, so a tile can say what is left in two words (2026-12-22).
const needsRebuild = (): ConnectionState => ({ label: t(`capabilities.capabilityFieldRow.needsRebuild`), tone: `warning`, rank: 1 });
const needsPairing = (): ConnectionState => ({ label: t(`capabilities.connections.needsPairing`), tone: `warning`, rank: 1 });
// (2026-12-23) On its way by itself: a gateway starting, a model downloading. It asks for nothing, so it is neither amber
// nor listed with what needs attention, where a start of two seconds read as a connection that had broken.
const settingUp = (): ConnectionState => ({ label: t(`capabilities.connections.settingUp`), tone: `info`, rank: 2, vague: true, busy: true });
// A code held out to be typed elsewhere is waiting on the reader, though the daemon calls it settling so it is re-read.
const movesByItself = ({ status }: CapabilitySummary): boolean => status.state === `pending` && status.settling === true && status.code === undefined;
const online = (): ConnectionState => ({ label: t(`capabilities.connections.online`), tone: `success`, rank: 3 });
const offline = (): ConnectionState => ({ label: t(`capabilities.connections.offline`), tone: `neutral`, rank: 2 });

// (2026-10-15) A PC whose Windows side is down while a WSL distro on it still answers is neither offline nor fine: the
// agent can still reach it through the distro, and the sandbox is putting the Windows side back through it. Amber, and
// sorted with what needs a look, since a Windows side that stays down is the owner's to see to.
const partlyConnected = (awake: readonly string[]): ConnectionState => ({
    label: t(`capabilities.connections.partlyConnected`),
    tone: `warning`,
    rank: 1,
    note: t(`capabilities.connections.partlyConnectedNote`, { sides: awake.map(environmentName).join(`, `) }, awake.length),
});

// A machine's presence as its roster entry says it (the contract's `machinePresence`); not yet in the roster is offline.
export const hostPresence = (host: Pick<HostSummary, `environments`> | undefined): MachinePresence => machinePresence(host?.environments ?? []);

// What a connected machine's agent may do out there, in the words its own tile uses. Read from the effects rather
// than the config so the pairing dialog, wherever it is opened from — the capability tile, an offline device's page
// — promises exactly what the tile's switches say. The floor, and the fallback for a config too old to describe
// itself, is reading files: no tile grants less.
export const machineGrants = (instance: CapabilitySummary | undefined): string => {
    // Asked of a tile that hands on no machine — or of nothing at all, while the manifest is still arriving — the
    // answer is the floor rather than a guess, and never the throw an unknown kind would cost (capabilityEffects
    // indexes its kinds).
    if (instance?.kind !== `device`) {
        return t(`capabilities.connections.readFiles`);
    }
    const machine = capabilityEffects({ kind: instance.kind, id: instance.id, config: instance.config }).find((effect) => effect.kind === `machine`);
    return machine === undefined ? t(`capabilities.connections.readFiles`) : grantList(machine.grants);
};

// What a browser's switches add up to, read off the same effects the tile renders, so dialog and disclosure agree.
export const browserGrants = (instance: CapabilitySummary): string => {
    const browser = capabilityEffects({ kind: instance.kind, id: instance.id, config: instance.config }).find(
        (effect) => effect.kind === `own-browser`,
    );
    const grants = browser === undefined ? [] : browser.grants;
    return grants.length === 0 ? t(`capabilities.connections.nothingUntilSwitch`) : grantList(grants);
};

/** A phone's system by the name people know it by: "Android 16", or for a Wear OS watch "Wear OS (Android 14)", since a
 *  watch's Android release is not the Wear OS version its owner sees. */
export const phoneRelease = (facts: Pick<PhoneFacts, `android` | `form`>): string =>
    facts.form === `watch` ? `Wear OS (Android ${facts.android})` : `Android ${facts.android}`;

// How a connected phone names itself and its system: "Google Pixel 8 · Android 16".
export const phoneSystem = (facts: Pick<PhoneFacts, `device` | `android` | `form`>): string => `${facts.device} · ${phoneRelease(facts)}`;

// What a phone's switches add up to, read off the same effects the tile renders, as the chips its pairing draws.
export const phoneGrants = (instance: CapabilitySummary): GrantChip[] => {
    const phone = capabilityEffects({ kind: instance.kind, id: instance.id, config: instance.config }).find((effect) => effect.kind === `own-phone`);
    return phoneGrantChips(phone === undefined ? [] : phone.grants);
};

// The kinds whose sign-in is a window the user drives themselves, rather than a credential they paste: a profile in
// the sandbox's own browser.
export const signsInByHand = (kind: CapabilityKind | undefined): boolean => traitsOf(kind ?? ``)?.sandboxBrowser === true;

// A machine knows something truer about itself than its stored status: whether it answers, read live off its roster
// (`presence`, the same `machinePresence` the Devices board and a call's routing read). A card lent to a machine is
// online or partly connected by that alone, whatever the status said when it was last read: a status stored as pending
// while the machine answered read as "needs setup" beside a Devices page acting on it (2026-10-13). Only when nothing
// of it answers does the status say which way: offline once it has connected, or still to be paired.
export const connectionState = (kind: CapabilityKind, instance: CapabilitySummary, presence?: MachinePresence): ConnectionState => {
    if (movesByItself(instance)) {
        return settingUp();
    }
    // An MCP server is pending for one reason only: its sign-in is missing, or its server no longer accepts it
    // (mcp.handler.ts). Unreachable is its `error`, a different row.
    if ((signsInByHand(kind) && awaitingLogin(instance)) || (kind === `mcp` && instance.status.state === `pending`)) {
        return needsSignIn();
    }
    const lent = instance.status.state === `active` || instance.status.state === `pending`;
    if (kind === `device` && lent && presence?.kind === `online`) {
        return online();
    }
    if (kind === `device` && lent && presence?.kind === `partly`) {
        return partlyConnected(presence.awake);
    }
    if (kind === `device` && (instance.status.state === `active` || machineAway(instance))) {
        return offline();
    }
    if (rebuildStep(kind, instance)) {
        return needsRebuild();
    }
    if (neverPaired(kind, instance)) {
        return needsPairing();
    }
    return connectionStates()[instance.status.state];
};

// A peer nobody has paired yet. A machine that is paired and away was read as offline before this is asked; a browser or a
// phone that is away stays pending too, so those are told apart by the daemon's words, as a rebuild is.
export const neverPaired = (kind: CapabilityKind, instance: CapabilitySummary): boolean =>
    instance.status.state === `pending` && (kind === `device` || (traitsOf(kind)?.peer !== undefined && asksToConnect(instance)));

const asksToConnect = (instance: CapabilitySummary): boolean => String(instance.status.detail).startsWith(`click Connect`);

// The daemon's sentence only repeats what the row already draws: a machine that is away beside its Reconnect, a first
// pairing beside its Connect, a sign-in beside its Log in. Said again under the row it made three of one fact.
export const detailSaidByRow = (kind: CapabilityKind, instance: CapabilitySummary): boolean =>
    machineAway(instance) ||
    (traitsOf(kind)?.peer !== undefined && instance.status.state === `pending` && asksToConnect(instance)) ||
    (signsInByHand(kind) && awaitingLogin(instance));

// A paired machine holding no socket: the daemon stores it as pending, with the contract's away detail, since the agent
// cannot use it; to its owner it is offline, not unfinished. Read as "needs setup", with a Connect beside it, a machine
// whose sandbox had restarted invited a fresh pairing that nothing needed (2026-11-17).
export const machineAway = (instance: CapabilitySummary): boolean =>
    instance.status.state === `pending` && instance.status.detail === DEVICE_AWAY_DETAIL;
