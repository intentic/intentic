import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { listedDevice } from "../../../../testing/listedDevice";
import { machineRows } from "../deviceRows";
import {
    backupDoorOf,
    backupRows,
    backupWarnings,
    foldRunLine,
    passphraseStrength,
    phaseWords,
    runCounts,
    selfBackupWarning,
    standingOf,
    standingWords,
    startRun,
    STALE_AFTER_MS,
    warningWords,
    workingOn,
} from "./deviceBackups";

// A computer's Backups section and a sandbox's Overview warning, read without mounting either: which side backs up, how
// each sandbox stands, what is worth a warning, the kit's passphrase, and a run folded from its stream.

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60_000;

const facts = (overrides: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: `Linux`,
    arch: `x64`,
    shell: `/bin/bash`,
    home: `/home/ada`,
    roots: [`/home/ada`],
    features: [`backup-drive`, `restore-create`],
    sandboxBackups: true,
    ...overrides,
});

const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    name: slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: `ghcr.io/intentic/sandbox:latest`,
    lastBackup: { at: NOW - DAY, repo: `/home/ada/.intentic/backups/${slug}` },
    ...overrides,
});

const computer = (key: string, overrides: Partial<Device> = {}): Device =>
    listedDevice({ key, label: key, hostId: key, online: true, manages: true, facts: facts(), sandboxes: [], ...overrides });

const machine = (device: Device) => {
    const [row] = machineRows([device], undefined, NOW);
    if (row === undefined) {
        throw new Error(`no row`);
    }
    return row;
};

// Which side backs up

test(`backs up through a computer whose agent says it can, and only there`, () => {
    expect(backupDoorOf(machine(computer(`rog`)))).toMatchObject({ hostId: `rog`, online: true, restore: true });
    expect(backupDoorOf(machine(computer(`old`, { facts: facts({ features: [] }) })))).toBeUndefined();
    expect(backupDoorOf(machine(computer(`held`, { manages: false })))).toBeUndefined();
    expect(backupDoorOf(machine(computer(`half`, { facts: facts({ features: [`backup-drive`] }) })))?.restore).toBe(false);
});

test(`keeps an offline computer's section, held`, () => {
    expect(backupDoorOf(machine(computer(`air`, { online: false })))).toMatchObject({ hostId: `air`, online: false });
});

// How each sandbox stands

test(`says never, days old, recent, or not reported`, () => {
    expect(standingOf(box(`a`, { lastBackup: null }), NOW)).toEqual({ kind: `never` });
    expect(standingOf(box(`a`, { lastBackup: { at: NOW - STALE_AFTER_MS - 1, repo: `/r` } }), NOW)).toMatchObject({ kind: `stale` });
    expect(standingOf(box(`a`, { lastBackup: { at: NOW - DAY, repo: `/r` } }), NOW)).toMatchObject({ kind: `fresh`, repo: `/r` });
    expect(standingOf(box(`a`, { lastBackup: undefined }), NOW)).toEqual({ kind: `unknown` });
});

test(`lists a person's sandboxes only, the ones needing a backup first`, () => {
    const door = backupDoorOf(
        machine(
            computer(`rog`, {
                sandboxes: [
                    box(`zeta`),
                    box(`alpha`),
                    box(`fresh-never`, { lastBackup: null }),
                    box(`runner-rog`),
                    box(`helper`, { runnerOf: { url: `https://x`, name: null } }),
                    box(`kept`, { keptElsewhere: `linux` }),
                ],
            }),
        ),
    );
    if (door === undefined) {
        throw new Error(`no door`);
    }
    expect(backupRows(door, NOW).map((row) => row.slug)).toEqual([`fresh-never`, `alpha`, `zeta`]);
});

test(`words a row by when and where its newest backup went`, () => {
    expect(standingWords({ kind: `never` }, NOW)).toEqual({ when: `Never backed up`, where: undefined, warn: true });
    const stale = standingWords({ kind: `stale`, at: NOW - 4 * DAY, repo: `E:\\backups` }, NOW);
    expect(stale).toMatchObject({ where: `E:\\backups`, warn: true });
    expect(stale.when).toStartWith(`Backed up 4`);
});

// What is worth a warning

test(`warns about sandboxes never backed up, then the daily round off, then backups days old`, () => {
    const door = backupDoorOf(
        machine(
            computer(`rog`, {
                sandboxes: [box(`a`, { lastBackup: null }), box(`b`, { lastBackup: null }), box(`c`, { lastBackup: { at: NOW - 5 * DAY, repo: `/r` } })],
            }),
        ),
    );
    if (door === undefined) {
        throw new Error(`no door`);
    }
    const warnings = backupWarnings(backupRows(door, NOW), false);
    expect(warnings.map((warning) => warning.kind)).toEqual([`never`, `daily-off`, `stale`]);
    expect(warnings.map(warningWords)).toEqual([`a, b have never been backed up.`, `Daily backups are off.`, `c hasn't been backed up for over 3 days.`]);
    expect(backupWarnings(backupRows(door, NOW), undefined).map((warning) => warning.kind)).toEqual([`never`, `stale`]);
});

test(`warns this sandbox's Overview by its own backup first, then by its computer's round`, () => {
    const rows = (sandboxes: DeviceSandbox[], extra: Partial<DeviceFacts> = {}) =>
        machineRows([computer(`rog`, { sandboxes, facts: facts(extra) })], undefined, NOW);
    expect(selfBackupWarning(rows([box(`me`, { lastBackup: null })]), `me`, NOW)).toMatchObject({ kind: `never`, machine: { key: `rog` } });
    expect(selfBackupWarning(rows([box(`me`, { lastBackup: { at: NOW - 4 * DAY, repo: `/r` } })]), `me`, NOW)).toMatchObject({ kind: `stale`, at: NOW - 4 * DAY });
    expect(selfBackupWarning(rows([box(`me`)], { sandboxBackups: false }), `me`, NOW)).toMatchObject({ kind: `daily-off` });
    expect(selfBackupWarning(rows([box(`me`)]), `me`, NOW)).toBeUndefined();
    expect(selfBackupWarning(rows([box(`other`, { lastBackup: null })]), `me`, NOW)).toBeUndefined();
    // An agent too old to back up says nothing either way.
    expect(selfBackupWarning(rows([box(`me`, { lastBackup: null })], { features: [] }), `me`, NOW)).toBeUndefined();
});

// The kit's passphrase

test(`calls a passphrase short under twelve characters, and long plain words strong`, () => {
    expect(passphraseStrength(`short-one`)).toBe(`short`);
    expect(passphraseStrength(`aaaaaaaaaaaaaaaa`)).toBe(`weak`);
    expect(passphraseStrength(`lowercaseonly`)).toBe(`weak`);
    expect(passphraseStrength(`lowercasephrase`)).toBe(`fair`);
    expect(passphraseStrength(`Mixed-Case-42!`)).toBe(`strong`);
    expect(passphraseStrength(`correct horse battery staple`)).toBe(`strong`);
});

// A run, folded from its stream

test(`folds restic's readings and each sandbox's end into a run`, () => {
    let run = startRun(`E:\\backups`, [
        { slug: `a`, name: `Alpha` },
        { slug: `b`, name: `Beta` },
    ]);
    run = foldRunLine(run, { kind: `progress`, slug: `a`, phase: `backing-up`, percent: 0.5, bytesDone: 5, bytesTotal: 10 });
    expect(workingOn(run)).toBe(`a`);
    expect(run.states[`a`]).toMatchObject({ phase: `backing-up`, percent: 0.5 });
    run = foldRunLine(run, { kind: `sandbox`, slug: `a`, result: `done`, snapshot: `abc12345` });
    run = foldRunLine(run, { kind: `sandbox`, slug: `b`, result: `failed`, reason: `the drive is full` });
    run = foldRunLine(run, { kind: `done`, ok: 1, failed: 1 });
    expect(runCounts(run)).toEqual({ ended: 2, done: 1, failed: 1, total: 2 });
    expect(run.states[`b`]?.reason).toBe(`the drive is full`);
    expect(foldRunLine(run, { kind: `error`, message: `gone` }).error).toBe(`gone`);
});

test(`says a restore's steps in words, and a step this build does not know as ic said it`, () => {
    expect(phaseWords(`files`)).toBe(`Restoring its files`);
    expect(phaseWords(`defragmenting`)).toBe(`defragmenting`);
});
