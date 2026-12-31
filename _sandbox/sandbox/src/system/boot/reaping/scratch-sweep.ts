import { readdir, rm, stat } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";

// Prefix-and-age sweep for /tmp state a crashed or soft-timed-out turn can leave behind (capture dirs, patch dirs,
// delegation signal files); worktrees are not here, archive/discard owns those. Hourly on the housekeeping clock
// (bootstrap/boot-chores.ts, 2026-12-07): it rode the reaper's minute pass before, which no longer wakes on a sandbox
// holding nothing.
const TMP_SWEEPS: readonly { readonly prefix: string; readonly maxAgeMs: number }[] = [
    { prefix: "intentic-run-", maxAgeMs: 24 * 3_600_000 },
    { prefix: "intentic-classify-", maxAgeMs: 6 * 3_600_000 },
    { prefix: "intentic-land-", maxAgeMs: 6 * 3_600_000 },
    // An offloaded command's scratch: bin/offload-run's offload-snapshot-* and offload-patch-*, which a killed run leaves,
    // and a runner's own offload-* (runners/runner-command.ts). A day, like a run's capture: past any run's timeout (six
    // hours at most), and a patch that would not apply is left there on purpose, for someone to apply by hand.
    { prefix: "offload-", maxAgeMs: 24 * 3_600_000 },
    // What a turn's own directory leaves when the daemon dies before the turn's end removes it: Pi's launch files (with an
    // endpoint's key in them), Cursor's copied skills, the masking wrapper's command files; and the sessions of a jailed
    // turn with no conversation (placement/jail-placement.ts), which nobody resumes. Written as the turn starts and read
    // for as long as it runs, so their age says when it started: a week is past any turn.
    ...["intentic-pi-", "intentic-cursor-skills-", "intentic-mask-", "intentic-jail-sessions-"].map((prefix) => ({ prefix, maxAgeMs: 7 * 24 * 3_600_000 })),
    // A Devin sign-in's home (runtimes/devin/accounts/devin-login.ts), which holds the key once a code is redeemed: removed
    // as the sign-in ends, fifteen minutes at most, unless the daemon stopped first.
    { prefix: "intentic-devin-login-", maxAgeMs: 24 * 3_600_000 },
    // What a boot was putting back in /tmp when it died (restarts/carried-scratch.ts); the next one starts a new one.
    { prefix: ".intentic-carried-", maxAgeMs: 24 * 3_600_000 },
    // What an app started on the owner's screen (desktop/screen-apps.ts) or on the sandbox's desktop
    // (native-apps/debian/open.ts) printed, a directory per start. A week after its last line; an app still running
    // keeps writing to the file it holds open.
    ...["intentic-screen-app-", "intentic-linux-app-"].map((prefix) => ({ prefix, maxAgeMs: 7 * 24 * 3_600_000 })),
    // bin/devices' scratch: the tar a folder travels as (push, copy, a run's gathered artifacts) and exec's stage and
    // delta. Each removes its own as it exits; a refused push (before it did) and a killed exec left theirs (2026-11-24,
    // rog: 7.4 GB of push tars and an exec's 0.5 GB delta in one sandbox's /tmp). A day is past any still packing or sending.
    ...["devices-push-", "devices-copy-", "devices-run-", "devices-exec-"].map((prefix) => ({ prefix, maxAgeMs: 24 * 3_600_000 })),
];

// How old a /tmp entry of this name may get before the sweep removes it; undefined for one it never touches.
export const tmpSweepAgeOf = (entry: string): number | undefined => TMP_SWEEPS.find((candidate) => entry.startsWith(candidate.prefix))?.maxAgeMs;
const SIGNALS_SWEEP = { dir: join(tmpdir(), "intentic", "agent-signals"), maxAgeMs: 24 * 3_600_000 };

// A directory's own mtime freezes at creation, so age is judged by the newest file inside it.
const newestMtime = async (path: string): Promise<number | undefined> => {
    // Gone since the listing: nothing to age.
    const stats = await stat(path).catch(undefinedIfMissing);
    if (stats === undefined) {
        return undefined;
    }
    if (!stats.isDirectory()) {
        return stats.mtimeMs;
    }
    const children = await readdir(path).catch((): string[] => []);
    const stamps = await Promise.all(children.map(async (child) => (await stat(join(path, child)).catch(undefinedIfMissing))?.mtimeMs ?? 0));
    return Math.max(stats.mtimeMs, ...stamps);
};

export interface ScratchSweepDeps {
    // The /tmp capture dirs of jobs kept running for the person, which the sweep leaves however quiet they are.
    readonly keptJobDirs?: (root: string) => Promise<readonly string[]>;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// Removes `path` once the freshest thing in it is `maxAgeMs` old; answers whether it did. A failure is written rather
// than thrown: one entry the sweep cannot read or remove leaves the others to it.
const expire = async (path: string, maxAgeMs: number, now: number, logger: Pick<Logger, "warn">): Promise<boolean> => {
    try {
        const freshest = await newestMtime(path);
        if (freshest === undefined || freshest > now - maxAgeMs) {
            return false;
        }
        await rm(path, { recursive: true, force: true });
        return true;
    } catch (error) {
        logger.warn({ err: error, path }, "reaper: an expired temp entry could not be swept");
        return false;
    }
};

/** Removes the expired scratch under /tmp and the expired signal files; never rejects. */
export const sweepScratch = async (deps: ScratchSweepDeps, now: number = Date.now()): Promise<void> => {
    const tmp = tmpdir();
    const entries = await readdir(tmp).catch((): string[] => []);
    // A job kept for the person writes nothing while it runs quietly, and its file is what takes it back after a restart.
    const kept = new Set((await deps.keptJobDirs?.(tmp)) ?? []);
    const signals = await readdir(SIGNALS_SWEEP.dir).catch((): string[] => []);
    const swept = await Promise.all([
        ...entries.flatMap((entry) => {
            const maxAgeMs = tmpSweepAgeOf(entry);
            const path = join(tmp, entry);
            return maxAgeMs === undefined || kept.has(path) ? [] : [expire(path, maxAgeMs, now, deps.logger)];
        }),
        ...signals.map((entry) => expire(join(SIGNALS_SWEEP.dir, entry), SIGNALS_SWEEP.maxAgeMs, now, deps.logger)),
    ]);
    const removed = swept.filter(Boolean).length;
    if (removed > 0) {
        deps.logger.info({ removed }, "reaper: swept expired temp state");
    }
};
