import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { machineRows } from "../deviceRows";
import { box as anyBox, computer, facts, GIB, NOW } from "../../../../testing/machines";
import { backupDoorOf, backupRows, backupWarnings, dailyCost, dailyWords, foldRunLine, runCounts, startRun, warningWords } from "./deviceBackups";

// A computer's Backups section and a sandbox's Overview warning, read without mounting either: which side backs up, how
// each sandbox stands, what the daily round costs in disk, what is worth a warning, the kit's passphrase, and a run
// folded from its stream.

const DAY = 24 * 60 * 60_000;

const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox =>
    anyBox(slug, { usage: undefined, lastBackup: { at: NOW - DAY, repo: `/home/ada/.intentic/backups/${slug}` }, ...overrides });

const machine = (device: Device) => {
    const [row] = machineRows([device], undefined, NOW);
    if (row === undefined) {
        throw new Error(`no row`);
    }
    return row;
};

// Which side backs up

test(`backs up through a computer whose agent says it can, and only there`, () => {
    expect(backupDoorOf(machine(computer(`rog`)))).toMatchObject({ hostId: `rog`, online: true, restore: true, deletes: true, generations: false });
    expect(backupDoorOf(machine(computer(`old`, { facts: facts({ features: [] }) })))).toBeUndefined();
    expect(backupDoorOf(machine(computer(`held`, { manages: false })))).toBeUndefined();
    expect(backupDoorOf(machine(computer(`half`, { facts: facts({ features: [`backup-drive`] }) })))).toMatchObject({ restore: false, deletes: false });
});

test(`keeps an offline computer's section, held`, () => {
    expect(backupDoorOf(machine(computer(`air`, { online: false })))).toMatchObject({ hostId: `air`, online: false });
});

// How each sandbox stands

test(`lists a person's sandboxes only, by name, with what each and its backup take on disk`, () => {
    const door = backupDoorOf(
        machine(
            computer(`rog`, {
                sandboxes: [
                    box(`zeta`, { backupBytes: 3 * GIB, usage: { diskBytes: 9 * GIB } }),
                    box(`alpha`),
                    box(`beta-none`, { lastBackup: null, backupBytes: null }),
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
    const rows = backupRows(door, NOW);
    expect(rows.map((row) => row.slug)).toEqual([`alpha`, `beta-none`, `zeta`]);
    expect(rows.map((row) => [row.bytes, row.diskBytes])).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [3 * GIB, 9 * GIB],
    ]);
});

// What the daily round costs

test(`says what the daily round takes on this disk, or would, about the sandboxes' own size`, () => {
    const door = backupDoorOf(
        machine(
            computer(`rog`, {
                sandboxes: [
                    box(`a`, { backupBytes: 2 * GIB, usage: { diskBytes: 10 * GIB } }),
                    box(`b`, { backupBytes: null, usage: { diskBytes: 6 * GIB } }),
                    // Another side's: not this section's, so not its cost.
                    box(`c`, { keptElsewhere: `linux`, backupBytes: 5 * GIB, usage: { diskBytes: 50 * GIB } }),
                ],
            }),
        ),
    );
    if (door === undefined) {
        throw new Error(`no door`);
    }
    const rows = backupRows(door, NOW);
    expect(dailyCost(rows, true)).toEqual({ kind: `kept`, bytes: 2 * GIB });
    expect(dailyCost(rows, false)).toEqual({ kind: `about`, bytes: 16 * GIB });
    // Turned on, nothing measured yet: what it will take.
    expect(dailyCost(backupRows(door, NOW).map((row) => ({ ...row, bytes: undefined })), true)).toEqual({ kind: `about`, bytes: 16 * GIB });
    expect(dailyCost([], false)).toEqual({ kind: `unknown` });

    expect(dailyWords(false, { kind: `about`, bytes: 16 * GIB })).toBe(`Off. Turning it on keeps one copy of each sandbox on this disk: about 16 GiB`);
    expect(dailyWords(false, { kind: `unknown` })).toBe(`Off. Turning it on keeps one copy of each sandbox on this disk`);
    expect(dailyWords(true, { kind: `kept`, bytes: 2 * GIB })).toBe(`Once a day, one encrypted copy of each sandbox: 2.0 GiB on this disk, leaving 10% of it free`);
    expect(dailyWords(true, { kind: `about`, bytes: 16 * GIB })).toBe(`Once a day, one encrypted copy of each sandbox: about 16 GiB on this disk, leaving 10% of it free`);
});

// What is worth a warning

test(`warns only of backups days old, and only while the daily round is on`, () => {
    const door = backupDoorOf(
        machine(
            computer(`rog`, {
                sandboxes: [box(`a`, { lastBackup: null }), box(`b`), box(`c`, { lastBackup: { at: NOW - 5 * DAY, repo: `/r` } })],
            }),
        ),
    );
    if (door === undefined) {
        throw new Error(`no door`);
    }
    const rows = backupRows(door, NOW);
    expect(backupWarnings(rows, true).map(warningWords)).toEqual([`c hasn't been backed up for over 3 days.`]);
    // Off, or not said: a sandbox with no backup, or an old one, is the owner's choice.
    expect(backupWarnings(rows, false)).toEqual([]);
    expect(backupWarnings(rows, undefined)).toEqual([]);
});

// A run, folded from its stream

test(`folds restic's readings and each sandbox's end into a run`, () => {
    let run = startRun(`E:\\backups`, [
        { slug: `a`, name: `Alpha` },
        { slug: `b`, name: `Beta` },
    ]);
    run = foldRunLine(run, { kind: `progress`, slug: `a`, phase: `backing-up`, percent: 0.5, bytesDone: 5, bytesTotal: 10 });
    expect(run.states[`a`]).toMatchObject({ phase: `backing-up`, percent: 0.5 });
    run = foldRunLine(run, { kind: `sandbox`, slug: `a`, result: `done`, snapshot: `abc12345` });
    run = foldRunLine(run, { kind: `sandbox`, slug: `b`, result: `failed`, reason: `the drive is full` });
    run = foldRunLine(run, { kind: `done`, ok: 1, failed: 1 });
    expect(runCounts(run)).toEqual({ ended: 2, done: 1, failed: 1, total: 2 });
    expect(run.states[`b`]?.reason).toBe(`the drive is full`);
    expect(foldRunLine(run, { kind: `error`, message: `gone` }).error).toBe(`gone`);
});
