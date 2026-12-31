import { type BackupTrouble, backupTroubleIn } from "@intentic/sandbox-contract/schemas/backup-trouble";
import type { DeviceBackups, SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { formatBinaryBytes, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type MachineRow, managerOf } from "../deviceRows";

// A COMPUTER'S BACKUPS, AS ITS PAGE AND A SANDBOX'S OVERVIEW SAY THEM (2026-12-15). The machine agent's `backup-drive`
// feature brings the ops behind a computer's Backups section (contracts/sandbox-backups.contract.ts): its daily round's
// switch, a backup onto a drive, the recovery kit, and with `restore-create` a restore onto a fresh computer; with
// `backup-delete`, what it keeps of a sandbox deleted. With `backup-generations` (2026-12-31) it keeps several of each, looks
// after them and has a place outside the computer: that half is backupGenerations.ts. Its listing carries each sandbox's
// newest backup (`lastBackup`) and what its backups take on that disk (`backupBytes`), and its facts whether the daily
// round is on. This file reads those into what the page draws: which side of the computer the ops go through, how each
// sandbox stands, what the daily round costs in disk, what to warn about, and a backup or restore folded from its stream.
// Backups are optional (2026-12-15): off is a quiet state, and only a round the owner turned on that has missed days is
// warned of.
// Pure (deviceBackups.test.ts); words built when read.

/** A backup older than this, while the daily round is on, is worth a warning: the round missed it for days. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

/** The side of a computer its backup ops go through, and what its agent offers there. */
export interface BackupDoor {
    readonly hostId: string;
    readonly device: Device;
    readonly online: boolean;
    /** It can make a sandbox from its drive backup (`restore-create`), not only back one up. */
    readonly restore: boolean;
    /** It can delete what it keeps of a sandbox on its own disk (`backup-delete`). */
    readonly deletes: boolean;
    /** It keeps several backups of each, looks after them and takes a copy outside the computer (`backup-generations`). */
    readonly generations: boolean;
}

const backsUp = (device: Device): boolean => device.hostId !== undefined && device.manages !== false && deviceSupports(device.facts, `backup-drive`);

/**
 * The side whose agent backs this computer's sandboxes up, or undefined where none can (an older agent, Manage sandboxes
 * off): the one the sandbox verbs already go through when it can, else any that answers, else any at all, held while offline.
 */
export const backupDoorOf = (machine: MachineRow): BackupDoor | undefined => {
    const able = machine.environments.map((side) => side.device).filter(backsUp);
    const manager = managerOf(machine)?.device;
    const door =
        able.find((device) => device === manager && device.online === true) ?? able.find((device) => device.online === true) ?? able[0];
    if (door?.hostId === undefined) {
        return undefined;
    }
    return {
        hostId: door.hostId,
        device: door,
        online: door.online === true,
        restore: deviceSupports(door.facts, `restore-create`),
        deletes: deviceSupports(door.facts, `backup-delete`),
        generations: deviceSupports(door.facts, `backup-generations`),
    };
};

/** A person's sandbox this side keeps, as the daemon's backup of the whole computer takes them: no runner, none kept elsewhere. */
const ownSandbox = (sandbox: DeviceSandbox): boolean =>
    sandbox.keptElsewhere === undefined && (sandbox.runnerOf ?? undefined) === undefined && !sandbox.slug.startsWith(`runner-`);

export type BackupStanding =
    /** This side holds none: never taken, or deleted. */
    | { readonly kind: `none` }
    | { readonly kind: `stale` | `fresh`; readonly at: number; readonly repo: string }
    /** The ic did not say (no `lastBackup` on its row). */
    | { readonly kind: `unknown` };

const standingOf = (sandbox: DeviceSandbox, now: number): BackupStanding => {
    const last = sandbox.lastBackup;
    if (last === undefined) {
        return { kind: `unknown` };
    }
    if (last === null) {
        return { kind: `none` };
    }
    return { kind: now - last.at > STALE_AFTER_MS ? `stale` : `fresh`, at: last.at, repo: last.repo };
};

/** One sandbox of the section's list. */
export interface BackupRow {
    readonly slug: string;
    readonly name: string;
    readonly running: boolean;
    readonly standing: BackupStanding;
    /** What its backups take on this computer's own disk; undefined with none there, or where the ic did not say. */
    readonly bytes: number | undefined;
    /** What the sandbox itself takes on disk, as the listing last measured it. */
    readonly diskBytes: number | undefined;
    /** Its generations, the looks at them and its copy outside the computer; undefined from an agent that keeps one. */
    readonly backups: DeviceBackups | undefined;
    /** What is wrong with them, the worst alone. */
    readonly trouble: BackupTrouble | undefined;
}

/** Whether the computer's daily round is on; undefined where its agent did not say. */
export const dailyOn = (door: BackupDoor): boolean | undefined => door.device.facts?.sandboxBackups;

/** The sandboxes the door lists, by name. */
export const backupRows = (door: BackupDoor, now: number): BackupRow[] =>
    (door.device.sandboxes ?? [])
        .filter(ownSandbox)
        .map((sandbox) => ({
            slug: sandbox.slug,
            name: sandbox.name ?? sandbox.slug,
            running: sandbox.running,
            standing: standingOf(sandbox, now),
            bytes: sandbox.backupBytes ?? undefined,
            diskBytes: sandbox.usage?.diskBytes,
            backups: door.generations ? sandbox.backups : undefined,
            trouble: door.generations ? backupTroubleIn({ backups: sandbox.backups, lastBackup: sandbox.lastBackup, daily: dailyOn(door) }, now) : undefined,
        }))
        .toSorted((a, b) => a.name.localeCompare(b.name));

/** Backups days old while the daily round is on: the one thing the section warns about. */
export interface BackupWarning {
    readonly kind: `stale`;
    readonly names: readonly string[];
}

/** What the section warns about (`daily` as last pressed or as the computer says): only a round that is on and missed days. */
export const backupWarnings = (rows: readonly BackupRow[], daily: boolean | undefined): BackupWarning[] => {
    const stale = rows.filter((row) => row.standing.kind === `stale`).map((row) => row.name);
    return daily === true && stale.length > 0 ? [{ kind: `stale`, names: stale }] : [];
};

/** A warning as one line. */
export const warningWords = (warning: BackupWarning): string =>
    t(`sandbox.deviceBackups.warn.stale`, { names: warning.names.join(`, `), count: warning.names.length }, warning.names.length);

// ---- What the daily round costs in disk ----

/**
 * What the daily round takes on this computer's disk: while it is on and the backups are measured,
 * what they take (`kept`); otherwise what they would, about the sandboxes' own size (`about`); `unknown` where the listing
 * measured neither.
 */
export type DailyCost = { readonly kind: `kept` | `about`; readonly bytes: number } | { readonly kind: `unknown` };

const total = (values: readonly (number | undefined)[]): number | undefined => {
    const known = values.filter((value) => value !== undefined);
    return known.length === 0 ? undefined : known.reduce((sum, value) => sum + value, 0);
};

export const dailyCost = (rows: readonly BackupRow[], daily: boolean | undefined): DailyCost => {
    const kept = daily === true ? total(rows.map((row) => row.bytes)) : undefined;
    if (kept !== undefined) {
        return { kind: `kept`, bytes: kept };
    }
    const about = total(rows.map((row) => row.diskBytes));
    return about === undefined ? { kind: `unknown` } : { kind: `about`, bytes: about };
};

// The switch's line on a computer that keeps a week of days and a month of weeks.
const severalWords = (daily: boolean | undefined, cost: DailyCost, size: string): string => {
    if (daily === false) {
        return cost.kind === `unknown` ? t(`sandbox.deviceBackups.daily.severalOff`) : t(`sandbox.deviceBackups.daily.severalOffAbout`, { size });
    }
    switch (cost.kind) {
        case `kept`:
            return t(`sandbox.deviceBackups.daily.severalKept`, { size });
        case `about`:
            return t(`sandbox.deviceBackups.daily.severalAbout`, { size });
        case `unknown`:
            return t(`sandbox.deviceBackups.daily.several`);
    }
};

/** The daily switch's line: what the round does, and what it takes or would take on this disk. `several` where it keeps more than the newest. */
export const dailyWords = (daily: boolean | undefined, cost: DailyCost, several = false): string => {
    const size = cost.kind === `unknown` ? `` : formatBinaryBytes(cost.bytes);
    if (several) {
        return severalWords(daily, cost, size);
    }
    if (daily === false) {
        return cost.kind === `unknown` ? t(`sandbox.deviceBackups.daily.off`) : t(`sandbox.deviceBackups.daily.offAbout`, { size });
    }
    switch (cost.kind) {
        case `kept`:
            return t(`sandbox.deviceBackups.daily.onKept`, { size });
        case `about`:
            return t(`sandbox.deviceBackups.daily.onAbout`, { size });
        case `unknown`:
            return t(`sandbox.deviceBackups.daily.on`);
    }
};

/** How a row says its newest backup: when, where it went, and whether that is worth a warning (days old, the round on). */
export interface StandingWords {
    readonly when: string;
    readonly where: string | undefined;
    readonly warn: boolean;
}

export const standingWords = (standing: BackupStanding, now: number, daily: boolean | undefined): StandingWords => {
    switch (standing.kind) {
        case `none`:
            return { when: t(`sandbox.deviceBackups.none`), where: undefined, warn: false };
        case `unknown`:
            return { when: t(`sandbox.deviceBackups.unknown`), where: undefined, warn: false };
        case `stale`:
        case `fresh`:
            return {
                when: t(`sandbox.deviceBackups.backedUp`, { ago: timeAgo(standing.at, { now, days: true }) }),
                where: standing.repo,
                warn: daily === true && standing.kind === `stale`,
            };
    }
};

// ---- This sandbox, for its Overview ----

/** This sandbox's backup days old on a computer whose daily round is on, and that computer, whose Backups section answers it. */
export interface SelfBackupWarning {
    readonly kind: `stale`;
    readonly machine: { readonly key: string; readonly label: string };
    readonly at: number;
}

/** The Overview's warning as one line. */
export const selfWarningWords = (warning: SelfBackupWarning, now: number): string =>
    t(`sandbox.sandboxBackupCard.stale`, { ago: timeAgo(warning.at, { now, days: true }) });

/**
 * The warning for the sandbox serving the page, where a computer whose daily round is on has let its backup go days old;
 * undefined otherwise. A round that is off, or a sandbox with no backup, is the owner's choice and says nothing.
 */
export const selfBackupWarning = (rows: readonly MachineRow[], ownSlug: string | undefined, now: number): SelfBackupWarning | undefined => {
    if (ownSlug === undefined) {
        return undefined;
    }
    for (const machine of rows) {
        const door = backupDoorOf(machine);
        const sandbox = door?.device.sandboxes?.find((listed) => listed.slug === ownSlug && ownSandbox(listed));
        if (door === undefined || sandbox === undefined) {
            continue;
        }
        const standing = standingOf(sandbox, now);
        return standing.kind === `stale` && dailyOn(door) === true
            ? { kind: `stale`, machine: { key: machine.key, label: machine.label }, at: standing.at }
            : undefined;
    }
    return undefined;
};

/** A folder as this side would spell one on a drive, for the field's placeholder: a drive letter on Windows, a mount elsewhere. */
export const folderExample = (door: BackupDoor): string => {
    const platform = door.device.platform ?? ``;
    if (platform.startsWith(`windows`) || door.device.facts?.home?.includes(`\\`) === true) {
        return `E:\\intentic-backups`;
    }
    return platform.startsWith(`darwin`) || platform.startsWith(`mac`) ? `/Volumes/Backup/intentic-backups` : `/media/backup/intentic-backups`;
};

// ---- The recovery kit's passphrase ----

/** The fewest characters a kit's passphrase may have (the contract's floor). */
export const PASSPHRASE_MIN = 12;

export type PassphraseStrength = `short` | `weak` | `fair` | `strong`;

// The characters a guesser has to try for each kind the passphrase uses.
const POOLS: readonly (readonly [RegExp, number])[] = [
    [/[a-z]/, 26],
    [/[A-Z]/, 26],
    [/[0-9]/, 10],
    [/[^a-zA-Z0-9]/, 33],
];

/**
 * How hard the passphrase is to guess, roughly: its length against the kinds of character it uses, with a phrase that
 * repeats a few characters counted as weak whatever its length. A long phrase of plain words reads strong.
 */
export const passphraseStrength = (passphrase: string): PassphraseStrength => {
    const length = [...passphrase].length;
    if (length < PASSPHRASE_MIN) {
        return `short`;
    }
    if (new Set(passphrase).size < 6) {
        return `weak`;
    }
    const pool = POOLS.reduce((sum, [kind, size]) => sum + (kind.test(passphrase) ? size : 0), 0);
    const bits = length * Math.log2(Math.max(pool, 2));
    return bits < 65 ? `weak` : bits < 85 ? `fair` : `strong`;
};

// ---- A backup onto a folder, or a restore, as it streams ----

/** One sandbox's part in a run: its step, restic's reading while it backs up, and how it ended. */
export interface SandboxRunState {
    readonly phase: string | undefined;
    readonly percent: number | undefined;
    readonly bytesDone: number | undefined;
    readonly bytesTotal: number | undefined;
    readonly result: `done` | `failed` | `skipped` | undefined;
    readonly reason: string | undefined;
    /** The new folder its files were put into, on that computer. */
    readonly into: string | undefined;
}

/** A run over several sandboxes, one after another: a backup onto a folder, or restores from one. */
export interface BackupRun {
    readonly folder: string;
    /** The run's own words where the folder does not say what it is: one sandbox put back from one of its backups. */
    readonly said?: { readonly going: string; readonly ended: string };
    /** The sandbox serving the page was stopped for it: it goes on, and this page hears no more of it. */
    readonly away?: boolean;
    readonly order: readonly string[];
    readonly names: Readonly<Record<string, string>>;
    readonly states: Readonly<Record<string, SandboxRunState>>;
    /** The run's own refusal, which ended it. */
    readonly error: string | undefined;
}

/** A sandbox that has not started its part yet. */
export const RUN_WAITING: SandboxRunState = { phase: undefined, percent: undefined, bytesDone: undefined, bytesTotal: undefined, result: undefined, reason: undefined, into: undefined };

export const startRun = (folder: string, sandboxes: readonly { readonly slug: string; readonly name: string }[], said?: BackupRun[`said`]): BackupRun => ({
    folder,
    ...(said === undefined ? {} : { said }),
    order: sandboxes.map((sandbox) => sandbox.slug),
    names: Object.fromEntries(sandboxes.map((sandbox) => [sandbox.slug, sandbox.name])),
    states: Object.fromEntries(sandboxes.map((sandbox) => [sandbox.slug, RUN_WAITING])),
    error: undefined,
});

const withState = (run: BackupRun, slug: string, patch: Partial<SandboxRunState>): BackupRun => ({
    ...run,
    order: run.order.includes(slug) ? run.order : [...run.order, slug],
    states: { ...run.states, [slug]: { ...(run.states[slug] ?? RUN_WAITING), ...patch } },
});

/** One line of the stream folded in. A summary changes nothing: the sandboxes' own lines already said it. */
export const foldRunLine = (run: BackupRun, line: SandboxBackupLine): BackupRun => {
    switch (line.kind) {
        case `progress`:
            return withState(run, line.slug, {
                phase: line.phase,
                percent: line.percent ?? undefined,
                bytesDone: line.bytesDone ?? undefined,
                bytesTotal: line.bytesTotal ?? undefined,
            });
        case `sandbox`:
            return withState(run, line.slug, { result: line.result, reason: line.reason, into: line.folder });
        case `error`:
            return { ...run, error: line.message };
        case `done`:
            return run;
    }
};

/** A slug's state, a stranger to the run reading as waiting. */
export const stateIn = (run: BackupRun, slug: string): SandboxRunState => run.states[slug] ?? RUN_WAITING;

/** How many ended, how many of those well, how many failed, and the whole. */
export interface RunCounts {
    readonly ended: number;
    readonly done: number;
    readonly failed: number;
    readonly total: number;
}

export const runCounts = (run: BackupRun): RunCounts => {
    const states = run.order.map((slug) => stateIn(run, slug));
    return {
        ended: states.filter((state) => state.result !== undefined).length,
        done: states.filter((state) => state.result === `done`).length,
        failed: states.filter((state) => state.result === `failed`).length,
        total: run.order.length,
    };
};

const PHASE_WORDS = {
    "backing-up": () => t(`sandbox.deviceBackups.phase.backingUp`),
    opening: () => t(`sandbox.deviceBackups.phase.opening`),
    image: () => t(`sandbox.deviceBackups.phase.image`),
    volumes: () => t(`sandbox.deviceBackups.phase.volumes`),
    files: () => t(`sandbox.deviceBackups.phase.files`),
    creating: () => t(`sandbox.deviceBackups.phase.creating`),
    tunnel: () => t(`sandbox.deviceBackups.phase.tunnel`),
    restoring: () => t(`sandbox.deviceBackups.phase.restoring`),
} satisfies Record<string, () => string>;

const knownPhase = (phase: string): phase is keyof typeof PHASE_WORDS => Object.hasOwn(PHASE_WORDS, phase);

/** A step in words; a step this build has no words for as the ic said it. */
export const phaseWords = (phase: string): string => (knownPhase(phase) ? PHASE_WORDS[phase]() : phase);

/** The share done, 0 to 1, while restic says it. */
export const runShare = (state: SandboxRunState): number | undefined =>
    state.percent === undefined ? undefined : Math.min(1, Math.max(0, state.percent));
