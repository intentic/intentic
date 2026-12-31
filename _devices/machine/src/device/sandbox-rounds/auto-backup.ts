import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import type { Log } from "@intentic/local-agent";
import { BackupCheckedAnswerSchema } from "@intentic/sandbox-contract/schemas/device-backups";
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { z } from "zod";
import { dailyBackupsOn, readMachineConfig } from "../../environments/machine.js";
import { type IcRun, lastLine, newRoundState, type Rounds, runRound, type SlugJob, startRounds } from "./ic-rounds.js";
import { lastJsonLine } from "../tools/json-lines.js";
import { deviceFeatures } from "../tools/ic-binary.js";
import { runIc } from "../tools/ic-run.js";
import { fleet, icInFlight } from "../tools/sandboxes.js";

// A copy of every sandbox on this machine once a day, only where the owner turned daily backups on (off by default:
// `dailyBackupsOn`): `ic sandbox backup <slug> --auto` writes an encrypted, incremental backup to the sandbox's repository
// (this machine's disk, or the folder or remote one `ic sandbox backup --repo` saved for it, which ic reads itself), and
// decides everything itself (skipped when one ran in the last day or so, when the disk is low, or while a swap is in
// flight; which older ones go). This file only keeps the clock, one sandbox at a time, and backs off from a sandbox whose
// backups keep failing, as auto-prepare does.
//
// (2026-12-31) Then the copy outside this machine, `ic sandbox backup <slug> --outside --auto`, for a machine whose owner
// named a place for it, whether or not the daily ones are on: ic answers `none` where there is no place. And once an hour
// a look at each sandbox's backups, `ic sandbox backup-check <slug> --auto`, which finds a week's work to do in one hour
// of a hundred and says `none` in the rest: by the hour, since it gives way to a busy machine and to every other ic run.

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
const autoBackupArgs = (slug: string): string[] => ["sandbox", "backup", slug, "--auto", "--json"];

const outsideArgs = (slug: string): string[] => ["sandbox", "backup", slug, "--outside", "--auto", "--json"];
const checkArgs = (slug: string): string[] => ["sandbox", "backup-check", slug, "--auto", "--json"];

// What `ic sandbox backup --json` answers, one line of it. `result` is ic's word, read as a string so a new one is
// still reported rather than dropped.
const BackupAnswerSchema = z.object({
    slug: z.string(),
    result: z.string(),
    snapshot: z.string().optional(),
    reason: z.string().optional(),
});

// The sentence a finished backup is logged as: ic's own answer when it gave one, else its last line.
export const backupNews = (slug: string, output: string): string => {
    const answer = lastJsonLine(output, BackupAnswerSchema);
    if (answer === undefined) {
        return `auto-backup ${slug}: ${lastLine(output) ?? "done"}`;
    }
    const detail = answer.result === "done" ? answer.snapshot : answer.reason;
    return `auto-backup ${slug}: ${answer.result}${detail === undefined ? "" : ` (${detail})`}`;
};

const BACKUP: SlugJob = {
    name: "auto-backup",
    run: async (slug) => await runIc(autoBackupArgs(slug), () => undefined),
    said: (slug, run) => backupNews(slug, run.output),
};

// The copy outside this machine, said as a backup is; `none`, a machine with no place for one, is no news.
export const outsideNews = (slug: string, output: string): string | undefined =>
    lastJsonLine(output, BackupAnswerSchema)?.result === "none" ? undefined : backupNews(slug, output).replace("auto-backup", "auto-backup-outside");

const OUTSIDE: SlugJob = {
    name: "auto-backup-outside",
    run: async (slug) => await runIc(outsideArgs(slug), () => undefined),
    said: (slug, run) => outsideNews(slug, run.output),
};

// What a look at a sandbox's backups found; nothing where none was due or another side of this machine looks.
export const checkNews = (slug: string, output: string): string | undefined => {
    const answer = lastJsonLine(output, BackupCheckedAnswerSchema);
    if (answer === undefined) {
        return `backup-check ${slug}: ${lastLine(output) ?? "done"}`;
    }
    if (answer.result === "none" || answer.result === "elsewhere") {
        return undefined;
    }
    const said = [...answer.found, ...(answer.reason === undefined ? [] : [answer.reason])].join("; ");
    return `backup-check ${slug}: ${answer.result}${said === "" ? "" : ` (${said})`}`;
};

// A look that gives way each hour for the same reason is said once, and again when it says something else.
const checkJob = (saidLast: Map<string, string>): SlugJob => ({
    name: "backup-check",
    run: async (slug) => await runIc(checkArgs(slug), () => undefined),
    said: (slug, run) => {
        const news = checkNews(slug, run.output);
        const again = news === saidLast.get(slug);
        if (news !== undefined) {
            saidLast.set(slug, news);
        }
        return again ? undefined : news;
    },
    givesWay: true,
});

/* THE DAILY TIDY, after the backups: `ic sandbox tidy` clears what swaps and removals leave behind on this machine (images
   no sandbox can go back to any more, records of sandboxes that are gone, the trash past its week). It never deletes a
   volume: a set no sandbox claims is moved into ic's trash, from which a person can still restore it for a week. */

const TIDY_ARGS = ["sandbox", "tidy", "--json"];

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
    // (2026-12-31) Repositories whose older backups went because the disk is filling up. An ic from 2026-12-15 on says it of
    // the repositories it trimmed to their newest one.
    trimmedBackups: z.array(z.object({ slug: z.string(), bytes: z.number().optional() })).default([]),
});

// One line for the whole tidy: what went, in counts, and the volumes nobody claims by name, since those stay.
export const tidyNews = (run: IcRun): string => {
    const answer = lastJsonLine(run.output, TidyAnswerSchema);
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
            : `older backups of ${answer.trimmedBackups.map((trimmed) => trimmed.slug).join(", ")}, given up for disk room`,
    ].filter((part) => part !== undefined);
    const trashed =
        answer.trashedVolumeSets.length === 0 ? "" : `; volumes no sandbox claims moved to the trash for a week: ${answer.trashedVolumeSets.join(", ")}`;
    // An ic that moves them names them above instead; one that only lists them leaves them named here.
    const listed = answer.orphanVolumes.filter((volume) => !answer.trashedVolumeSets.some((slug) => volume.endsWith(slug)));
    const kept = listed.length === 0 ? "" : `; volumes no sandbox claims, kept for you to decide: ${listed.join(", ")}`;
    return `auto-tidy: ${removed.length === 0 ? "nothing to clear" : `cleared ${removed.join(", ")}`}${trashed}${kept}`;
};

// An ic from before them refuses both verbs, and would be asked in vain every round.
const keepsGenerations = async (): Promise<boolean> => (await deviceFeatures()).includes("backup-generations");

const CHECK_FIRST_MS = 90 * 60_000;
const CHECK_EVERY_MS = 60 * 60_000;

// The hourly look. Not while a backup round is under way (`backups`), for the sandboxes it has yet to reach as well as the
// one it is at.
const startBackupChecks = (log: Log, backups: Pick<Rounds, "running">, { delayMs = 0 }: { readonly delayMs?: number } = {}): Rounds => {
    const state = newRoundState();
    const job = checkJob(new Map());
    const busy = { has: (slug: string) => backups.running() || icInFlight.has(slug) };
    return startRounds(
        "backup-check",
        log,
        delayMs + CHECK_FIRST_MS + Math.floor(Math.random() * FIRST_SPREAD_MS),
        () => CHECK_EVERY_MS + Math.floor(Math.random() * FIRST_SPREAD_MS),
        async () => {
            if (!backups.running() && (await keepsGenerations())) {
                await runRound(state, backupTargets(await fleet()), job, log, busy);
            }
        },
    );
};

// Both switches (`intentic-machine updates --backups`, `--tidy`) are re-read every round; a config that does not read
// skips the round, since it may be the one holding them off.
// `delayMs` pushes the first round later, for the second environment on one engine (resident.ts).
const startAutoBackup = (log: Log, { delayMs = 0 }: { readonly delayMs?: number } = {}): Rounds => {
    const state = newRoundState();
    const outside = newRoundState();
    return startRounds(
        "auto-backup",
        log,
        delayMs + FIRST_TICK_MS + Math.floor(Math.random() * FIRST_SPREAD_MS),
        () => TICK_MS + Math.floor(Math.random() * JITTER_MS),
        async () => {
            const config = await readMachineConfig();
            // Every daily one first: a copy that waits on a slow share never holds one up.
            if (dailyBackupsOn(config)) {
                await runRound(state, backupTargets(await fleet()), BACKUP, log);
            }
            if (await keepsGenerations()) {
                await runRound(outside, backupTargets(await fleet()), OUTSIDE, log);
            }
            if (config.sandboxTidy !== false) {
                // A throw (no ic at all) is a failed line like any other, since the round goes on.
                log(tidyNews(await runIc(TIDY_ARGS, () => undefined).catch((error: unknown): IcRun => ({ code: 1, output: errorMessage(error) }))));
            }
        },
    );
};

// Both rounds, which one stop ends.
export const startBackupRounds = (log: Log, options: { readonly delayMs?: number } = {}): Pick<Rounds, "stop"> => {
    const backups = startAutoBackup(log, options);
    const checks = startBackupChecks(log, backups, options);
    return {
        stop: () => {
            checks.stop();
            backups.stop();
        },
    };
};
