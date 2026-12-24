import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import { parseJsonWith } from "@intentic/base/json";
import type { Log } from "@intentic/local-agent";
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { z } from "zod";
import { dailyBackupsOn, readMachineConfig } from "../../environments/machine.js";
import { type IcRun, lastLine, newRoundState, type RoundState, type Rounds, runRound, startRounds } from "./ic-rounds.js";
import { runIc } from "../tools/ic-run.js";
import { fleet, icInFlight } from "../tools/sandboxes.js";

// A copy of every sandbox on this machine once a day, only where the owner turned daily backups on (off by default:
// `dailyBackupsOn`): `ic sandbox backup <slug> --auto` writes an encrypted, incremental backup, the one copy ic keeps, to
// the sandbox's repository (this machine's disk, or the folder or remote one `ic sandbox backup
// --repo` saved for it, which ic reads itself), and decides everything itself (skipped when one ran in the last day or
// so, when the disk is low, or while a swap is in flight). This file only keeps the clock, one sandbox at a time, and
// backs off from a sandbox whose backups keep failing, as auto-prepare does.

// Well clear of boot and of auto-prepare's first pull (auto-prepare.ts): twenty to forty minutes after start.
const FIRST_TICK_MS = 20 * 60_000;
const FIRST_SPREAD_MS = 20 * 60_000;
// Daily, jittered so a fleet's machines do not all read their disks in the same minute.
const TICK_MS = 24 * 60 * 60_000;
const JITTER_MS = 60 * 60_000;

// Stopped sandboxes too: one asleep at this round's moment (most of a machine's, most days) was never backed up when
// this took running ones only (rog, 2026-12-15: seven sandboxes, no backup between them). ic skips a stopped one
// backed up since it stopped, so one left stopped is not read again every day (backup.rs `auto_skip`). Never a runner,
// whose /work is a mirror of its parent's git and comes back from there, nor a parked one, down mid-swap.
// The other side of this computer's sandboxes are backed up by its own agent, into its own repos (ic: sandbox/side.blood);
// every environment runs this round for its own (resident.ts).
export const backupTargets = (boxes: readonly DeviceSandbox[]): string[] =>
    boxes
        .filter((box) => box.parked !== true && !box.slug.startsWith("runner-") && box.keptElsewhere === undefined)
        .map((box) => box.slug);

// `--auto` is what lets ic say "not now"; `--json` is the one line this reads back.
export const autoBackupArgs = (slug: string): string[] => ["sandbox", "backup", slug, "--auto", "--json"];

// What `ic sandbox backup --json` answers, one line of it. `result` is ic's word, read as a string so a new one is
// still reported rather than dropped.
const BackupAnswerSchema = z.object({
    slug: z.string(),
    result: z.string(),
    snapshot: z.string().optional(),
    reason: z.string().optional(),
});

const backupAnswer = (line: string): z.infer<typeof BackupAnswerSchema> | undefined => parseJsonWith(line, BackupAnswerSchema);

// The sentence a finished backup is logged as: ic's own answer when it gave one, else its last line.
export const backupNews = (slug: string, output: string): string => {
    const answer = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .map(backupAnswer)
        .findLast((found) => found !== undefined);
    if (answer === undefined) {
        return `auto-backup ${slug}: ${lastLine(output) ?? "done"}`;
    }
    const detail = answer.result === "done" ? answer.snapshot : answer.reason;
    return `auto-backup ${slug}: ${answer.result}${detail === undefined ? "" : ` (${detail})`}`;
};

export const newBackupState = (): RoundState => newRoundState();

// Split from the scheduler so the decisions are asserted with a fake backup, no timers and no ic.
export const runBackupRound = async (
    state: RoundState,
    boxes: readonly DeviceSandbox[],
    backup: (slug: string) => Promise<IcRun>,
    log: Log,
    busy: ReadonlySet<string> = icInFlight,
): Promise<void> =>
    await runRound(state, backupTargets(boxes), { name: "auto-backup", run: backup, said: (slug, run) => backupNews(slug, run.output) }, log, busy);

/* THE DAILY TIDY, after the backups: `ic sandbox tidy` clears what swaps and removals leave behind on this machine (images
   no sandbox can go back to any more, records of sandboxes that are gone, the trash past its week). It never deletes a
   volume: a set no sandbox claims is moved into ic's trash, from which a person can still restore it for a week. */

export const autoTidyArgs = (): string[] => ["sandbox", "tidy", "--json"];

// What `ic sandbox tidy --json` answers. Each list defaults to empty, so an ic that leaves one out reads as "none".
const TidyAnswerSchema = z.object({
    images: z.array(z.string()).default([]),
    records: z.array(z.string()).default([]),
    purgedFromTrash: z.array(z.string()).default([]),
    orphanVolumes: z.array(z.string()).default([]),
    // From an ic that converges leftovers by itself (2026-10-05): volume sets no sandbox claims, moved into the trash so
    // its week starts; builds a rebuild left untagged; backups of sandboxes long gone or kept fresher by the other side.
    trashedVolumeSets: z.array(z.string()).default([]),
    danglingBuilds: z.number().default(0),
    backups: z.array(z.object({ slug: z.string(), reason: z.string().optional() })).default([]),
    // (2026-12-15) Repositories from when several backups were kept, trimmed to their newest (ic's backup.rs `trim_to_one`).
    trimmedBackups: z.array(z.object({ slug: z.string(), bytes: z.number().optional() })).default([]),
});

const tidyAnswer = (line: string): z.infer<typeof TidyAnswerSchema> | undefined => parseJsonWith(line, TidyAnswerSchema);

// One line for the whole tidy: what went, in counts, and the volumes nobody claims by name, since those stay.
export const tidyNews = (run: IcRun): string => {
    const answer = run.output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .map(tidyAnswer)
        .findLast((found) => found !== undefined);
    if (run.code !== 0 || answer === undefined) {
        return `auto-tidy: ${run.code === 0 ? "" : "failed — "}${lastLine(run.output) ?? "no output"}`;
    }
    const removed = [
        answer.images.length === 0 ? undefined : plural(answer.images.length, "image"),
        answer.danglingBuilds === 0 ? undefined : plural(answer.danglingBuilds, "leftover build"),
        answer.records.length === 0 ? undefined : `${plural(answer.records.length, "record")} of sandboxes that are gone`,
        answer.purgedFromTrash.length === 0 ? undefined : `${plural(answer.purgedFromTrash.length, "sandbox", "sandboxes")} from the trash`,
        answer.backups.length === 0 ? undefined : `${plural(answer.backups.length, "stale backup")} (${answer.backups.map((backup) => backup.slug).join(", ")})`,
        answer.trimmedBackups.length === 0
            ? undefined
            : `older backups of ${answer.trimmedBackups.map((trimmed) => trimmed.slug).join(", ")}, each repository trimmed to its newest`,
    ].filter((part) => part !== undefined);
    const trashed =
        answer.trashedVolumeSets.length === 0 ? "" : `; volumes no sandbox claims moved to the trash for a week: ${answer.trashedVolumeSets.join(", ")}`;
    // An ic that moves them names them above instead; one that only lists them leaves them named here.
    const listed = answer.orphanVolumes.filter((volume) => !answer.trashedVolumeSets.some((slug) => volume.endsWith(slug)));
    const kept = listed.length === 0 ? "" : `; volumes no sandbox claims, kept for you to decide: ${listed.join(", ")}`;
    return `auto-tidy: ${removed.length === 0 ? "nothing to clear" : `cleared ${removed.join(", ")}`}${trashed}${kept}`;
};

// The tidy, when its switch is on. A throw (no ic at all) is a failed line like any other, since the round goes on.
export const runTidy = async (tidy: () => Promise<IcRun>, log: Log): Promise<void> => {
    try {
        log(tidyNews(await tidy()));
    } catch (error) {
        log(`auto-tidy: failed — ${errorMessage(error)}`);
    }
};

// Both switches (`intentic-machine updates --backups`, `--tidy`) are re-read every round; a config that does not read
// skips the round, since it may be the one holding them off.
// `delayMs` pushes the first round later, for the second environment on one engine (resident.ts).
export const startAutoBackup = (log: Log, { delayMs = 0 }: { readonly delayMs?: number } = {}): Rounds => {
    const state = newBackupState();
    return startRounds(
        "auto-backup",
        log,
        delayMs + FIRST_TICK_MS + Math.floor(Math.random() * FIRST_SPREAD_MS),
        () => TICK_MS + Math.floor(Math.random() * JITTER_MS),
        async () => {
            const config = await readMachineConfig();
            if (dailyBackupsOn(config)) {
                await runBackupRound(state, await fleet(), async (slug) => await runIc(autoBackupArgs(slug), () => undefined), log);
            }
            if (config.sandboxTidy !== false) {
                await runTidy(async () => await runIc(autoTidyArgs(), () => undefined), log);
            }
        },
    );
};
