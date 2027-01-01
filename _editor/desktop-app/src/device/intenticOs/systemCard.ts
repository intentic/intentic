import type {
    IntenticOsChannel,
    IntenticOsGraphicsDriver,
    IntenticOsStatus,
    IntenticOsUpdateCheck,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName, StatusVariant } from "@intentic/ui";
import type { OsRunEnd, OsRunEvent, OsVerb } from "../../desktopOs";

// THIS SYSTEM, READ (src-tauri/src/os.rs runs `ic os`, system.ts holds it, System settings' SystemPane.vue draws it): what waits for the
// next boot and the press that restarts into it, the boot's health, how sandboxes are isolated, the channel the next
// boot runs, what a check found, and a change's lines as every window hears them. Pure, so each case is tested by value
// (systemCard.test.ts).

/** The two channels `ic os channel` takes, in the order the switch draws them. */
export const CHANNELS: readonly IntenticOsChannel[] = [`stable`, `beta`];

/** What waits for the next boot: an update staged (a switch of channel included), or the previous version queued. */
export type OsWaiting = `update` | `rollback`;

/** The version that failed its checks on this computer, after which it went back to the one before (ic's
 * update_trial.blood): ic never installs it again, and says so until a newer version has started well. */
export const failedUpdateOf = (status: IntenticOsStatus): { readonly version: string | undefined } | undefined =>
    status.failedUpdate === null ? undefined : { version: status.failedUpdate.version ?? undefined };

/** A queued rollback outranks a staged image: the previous system starts next. */
export const waitingOf = (status: IntenticOsStatus): OsWaiting | undefined => {
    if (status.rollbackQueued) {
        return `rollback`;
    }
    return status.staged === null ? undefined : `update`;
};

/** The version the next boot runs, when one waits and says which it is. */
export const waitingVersionOf = (status: IntenticOsStatus): string | undefined => {
    switch (waitingOf(status)) {
        case `rollback`:
            return status.rollback?.version ?? undefined;
        case `update`:
            return status.staged?.version ?? undefined;
        default:
            return undefined;
    }
};

/**
 * The change that restarts into what waits. A staged update is applied (`ic os update --apply`, the approval the OS
 * waits for); a queued rollback is restarted into (`ic os reboot`), since `ic os rollback` again would queue the other
 * system back.
 */
export type OsRestart = `applyUpdate` | `reboot`;

export const restartOf = (status: IntenticOsStatus): OsRestart | undefined => {
    switch (waitingOf(status)) {
        case `update`:
            return `applyUpdate`;
        case `rollback`:
            return `reboot`;
        default:
            return undefined;
    }
};

/** The previous version can be queued: one is kept, and nothing else waits for the next boot. */
export const canRollBack = (status: IntenticOsStatus): boolean => status.rollback !== null && !status.rebootRequired;

/** The channel can be switched: not over a queued rollback, which the switch's staged image would take the place of. */
export const canSwitchChannel = (status: IntenticOsStatus): boolean => !status.rollbackQueued;

/** An image reference's tag: `stable` in `https://intentic.dev/os/system:stable`, none for a bare name or a digest alone. */
export const tagOf = (image: string | null | undefined): string | undefined => {
    if (image === null || image === undefined) {
        return undefined;
    }
    const named = image.split(`@`)[0] ?? ``;
    const name = named.slice(named.lastIndexOf(`/`) + 1);
    const at = name.lastIndexOf(`:`);
    return at === -1 || at === name.length - 1 ? undefined : name.slice(at + 1);
};

/** The channel the next boot runs: a staged image's tag (a switch waits for the restart), else the booted one's. */
export const nextChannelOf = (status: IntenticOsStatus): string =>
    (status.staged === null ? undefined : tagOf(status.staged.image)) ?? status.channel;

/** One of the two channels, from whatever ic said; undefined for a tag the switch does not offer. */
export const channelOf = (value: string): IntenticOsChannel | undefined => CHANNELS.find((channel) => channel === value);

/** The boot's health as the card says it. */
export interface OsHealth {
    readonly verdict: `healthy` | `failing` | `unknown`;
    readonly tone: StatusVariant;
    /** Each check that failed, in ic's words. */
    readonly failed: readonly string[];
}

export const healthOf = (status: IntenticOsStatus): OsHealth => {
    switch (status.health.verdict) {
        case `green`:
            return { verdict: `healthy`, tone: `success`, failed: [] };
        case `red`:
            return { verdict: `failing`, tone: `danger`, failed: status.health.failed };
        default:
            return { verdict: `unknown`, tone: `neutral`, failed: [] };
    }
};

/** How sandboxes are isolated here, and whether the microVMs the policy asks for are missing (no `kata` runtime). */
export interface OsIsolation {
    readonly mode: IntenticOsStatus[`isolation`];
    readonly vmMissing: boolean;
}

export const isolationOf = (status: IntenticOsStatus): OsIsolation => ({
    mode: status.isolation,
    vmMissing: status.isolation !== `container` && !status.vmRuntime,
});

/** What a thing in the computer without a working driver is for its owner, as base/undriven.blood names it. */
const HARDWARE_ICONS = {
    wifi: `wifi`,
    network: `ports`,
    modem: `broadcast-tower`,
    bluetooth: `bluetooth`,
    sound: `volume-up`,
    graphics: `desktop`,
    camera: `camera`,
    disk: `database`,
    cardReader: `save`,
    usb: `plug`,
    touchpad: `trackpad`,
    input: `pointer`,
    fingerprint: `user`,
    other: `cpu`,
} as const satisfies Record<string, IconName>;
export type HardwareKind = keyof typeof HARDWARE_ICONS;

/** One thing in this computer the system cannot use: no driver, or one that `failed`. */
export interface UndrivenRow {
    readonly kind: HardwareKind;
    readonly icon: IconName;
    readonly about: string;
    readonly failed: boolean;
}

/** What this computer has and cannot use, none from a system that does not say. A kind a newer one adds is a device. */
export const undrivenOf = (status: IntenticOsStatus): UndrivenRow[] =>
    (status.withoutDriver ?? []).map(({ kind, name, id, failed }) => {
        const known = kind in HARDWARE_ICONS ? (kind as HardwareKind) : `other`;
        return { kind: known, icon: HARDWARE_ICONS[known], about: [name, id].filter((part) => part !== ``).join(` · `), failed };
    });

/** How an older NVIDIA card stands: NVIDIA's driver runs it, or why the free one does. `toNvidia` and `toFree` wait for a
 *  restart. */
export type GraphicsStanding = `nvidia` | `toNvidia` | `toFree` | `missing` | `failed` | `battery` | `off` | `none`;

/** The one step a person can take with it: restart into the driver that waits, or ask for the other one. */
export type GraphicsStep = `restart` | IntenticOsGraphicsDriver;

export interface GraphicsRow {
    /** Empty when the card has no name the system knows. */
    readonly card: string;
    readonly standing: GraphicsStanding;
    /** NVIDIA's driver to download, in MB. */
    readonly megabytes: number;
    readonly step: GraphicsStep | undefined;
}

const GRAPHICS_STEPS: Record<GraphicsStanding, GraphicsStep | undefined> = {
    nvidia: `nouveau`,
    toNvidia: `restart`,
    toFree: `restart`,
    // It downloads by itself, and the driver of this start stays until the next.
    missing: undefined,
    failed: `nvidia`,
    battery: `nvidia`,
    off: `nvidia`,
    none: undefined,
};

const graphicsStandingOf = (driver: string, next: string): GraphicsStanding => {
    if (driver === `nvidia`) {
        return next === `nvidia` ? `nvidia` : `toFree`;
    }
    switch (next) {
        case `nvidia`:
            return `toNvidia`;
        case `missing`:
        case `failed`:
        case `battery`:
        case `off`:
            return next;
        default:
            return `none`;
    }
};

/** The NVIDIA card whose driver is not simply a part of the system; nothing on any other computer. */
export const graphicsOf = ({ graphics }: IntenticOsStatus): GraphicsRow | undefined => {
    if (graphics === undefined) {
        return undefined;
    }
    const standing = graphicsStandingOf(graphics.driver, graphics.next);
    return { card: graphics.card, standing, megabytes: Math.round(graphics.bytes / 1_000_000), step: GRAPHICS_STEPS[standing] };
};

/** How a DisplayLink dock stands with the program its screens take (_hosts/os/base/displaylink.blood). */
export type DockStanding = `asks` | `missing` | `unfetched` | `starts` | `runs` | `failed` | `rests`;

export interface DockRow {
    /** What the dock calls itself; empty when it says nothing, or none is plugged in. */
    readonly dock: string;
    readonly standing: DockStanding;
    readonly megabytes: number;
    /** Where Synaptics' agreement is read. */
    readonly terms: string;
    /** The one step: accept the agreement, or take the program away again. */
    readonly step: `accept` | `remove`;
    /** It changes by itself in the next seconds. */
    readonly onItsWay: boolean;
}

const DOCK_STANDINGS: readonly DockStanding[] = [`asks`, `missing`, `unfetched`, `starts`, `runs`, `failed`, `rests`];

/** The dock that is plugged in, or the program there is for one; nothing on a computer that never had any. */
export const dockOf = ({ displaylink }: IntenticOsStatus): DockRow | undefined => {
    const standing = DOCK_STANDINGS.find((one) => one === displaylink?.state);
    if (displaylink === undefined || standing === undefined) {
        return undefined;
    }
    return {
        dock: displaylink.dock,
        standing,
        megabytes: Math.round(displaylink.bytes / 1_000_000),
        terms: displaylink.terms,
        step: standing === `asks` ? `accept` : `remove`,
        onItsWay: standing === `missing` || standing === `starts`,
    };
};

/** What a check for updates found, as the card says it. `waiting`: the version it found is the one staged already.
 * `failed`: the newest version is one that failed its checks on this computer, which ic never installs again. */
export type CheckSaid =
    | { readonly kind: `available`; readonly version: string | undefined }
    | { readonly kind: `current` }
    | { readonly kind: `waiting` }
    | { readonly kind: `failed`; readonly version: string | undefined };

export const checkSaidOf = (check: IntenticOsUpdateCheck | undefined, status: IntenticOsStatus): CheckSaid | undefined => {
    if (check === undefined) {
        return undefined;
    }
    if (!check.available) {
        return check.failed === null ? { kind: `current` } : { kind: `failed`, version: check.failed.version ?? undefined };
    }
    if (status.staged !== null && (check.version === null || check.version === status.staged.version)) {
        return { kind: `waiting` };
    }
    return { kind: `available`, version: check.version ?? undefined };
};

/** A change under way, as the card draws it: which, and every line it printed so far (the last few hundred). */
export interface OsRunProgress {
    readonly verb: OsVerb;
    readonly apply: boolean;
    readonly channel?: IntenticOsChannel;
    readonly lines: readonly string[];
}

/** The lines a run keeps: a download prints a line every few seconds for minutes. */
export const KEPT_LINES = 400;

export const startRun = (verb: OsVerb, apply: boolean, channel?: IntenticOsChannel): OsRunProgress =>
    channel === undefined ? { verb, apply, lines: [] } : { verb, apply, channel, lines: [] };

/** One moment of a change, folded into what the card draws: undefined once it has ended (`endOf` reads how). */
export const foldRun = (progress: OsRunProgress | undefined, event: OsRunEvent): OsRunProgress | undefined => {
    switch (event.kind) {
        case `started`:
            return startRun(event.verb, event.apply, event.channel ?? undefined);
        case `line`: {
            // Heard part way through, from a window that opened after it began: its verb is all there is to go on.
            const run = progress?.verb === event.verb ? progress : startRun(event.verb, false);
            return { ...run, lines: [...run.lines, event.text].slice(-KEPT_LINES) };
        }
        default:
            return undefined;
    }
};

/** How a change ended, from its last event. */
export const endOf = (event: OsRunEvent): OsRunEnd | undefined => {
    if (event.kind !== `exit`) {
        return undefined;
    }
    const { kind: _kind, ...end } = event;
    return end;
};

/** What is said of how a change ended: nothing for one whose result the status read after it shows. */
export type EndSaid = `restarting` | `shuttingDown` | `failed` | `timedOut` | `notOs` | `busy` | undefined;

export const endSaidOf = (end: OsRunEnd | undefined): EndSaid => {
    switch (end?.outcome) {
        case `done`:
            // This computer is on its way down; any other change shows itself in the status read after it.
            if (end.verb === `shutdown`) {
                return `shuttingDown`;
            }
            return end.apply ? `restarting` : undefined;
        case `failed`:
            return end.timedOut ? `timedOut` : `failed`;
        case `notOs`:
        case `busy`:
            return end.outcome;
        default:
            return undefined;
    }
};
