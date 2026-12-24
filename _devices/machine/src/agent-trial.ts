import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { readJsonIfExists, writeFileAtomic } from "@intentic/base/fs";
import type { Log } from "@intentic/local-agent";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { z } from "zod";
import { baseDir } from "./config.js";
import { readMachineConfig, updateMachineConfig } from "./environments/machine.js";
import { installedBuild, runningAsInstalledAgent } from "./installed.js";
import { agentPath, asideOf, launcherPath, vacate } from "./release.js";
import { MACHINE_VERSION } from "./version.js";

// A NEW AGENT IS ON TRIAL UNTIL IT HAS RUN FOR TEN MINUTES. An upgrade keeps the binary it replaced as `<bin>.previous`
// (upgrade.ts), and the agent it started writes a "healthy since" marker once it has stayed up that long, which is what
// drops the kept copy. An agent that instead keeps stopping (three starts in ten minutes without the marker, none of
// them ended by somebody asking) is put back to the one before it, by the next of its own starts or the next upgrade
// pass, whichever comes first, and its release is recorded so no upgrade moves this environment onto it again until a
// newer one is published. The CI fleet service is on the same trial over its own copy of the agent (ci-fleet/update.ts).
// The rules are pure over two small files, so they are asserted without a process to crash.

// How long a new agent has to stay up to be the one kept.
export const HEALTHY_AFTER_MS = 10 * 60_000;
// How many starts inside that window, none of them cleanly ended, make a crash loop.
export const CRASH_LOOP_STARTS = 3;

// Who is on trial.
export interface TrialSubject {
    // Where its starts and its proof are kept.
    readonly dir: string;
    // The binary its supervisor starts, and those that moved with it, which go back before it.
    readonly agent: string;
    readonly beside: readonly string[];
    // Whether this process is that installed binary.
    readonly runsHere: () => boolean;
    // Records a release as one not to go onto again, and lifts that.
    readonly skip: (version: string) => Promise<void>;
    readonly unskip: (version: string) => Promise<void>;
}

const AGENT: TrialSubject = {
    dir: baseDir,
    agent: agentPath,
    beside: [launcherPath],
    runsHere: runningAsInstalledAgent,
    skip: async (version) => void (await updateMachineConfig((config) => ({ ...config, skippedAgent: { version, at: Date.now() } }))),
    unskip: async (version) => {
        // allow(silent-catch): a config that does not read holds no skip this could lift
        if ((await readMachineConfig().catch(() => undefined))?.skippedAgent?.version === version) {
            await updateMachineConfig(({ skippedAgent: _lifted, ...rest }) => rest);
        }
    },
};

const startsPath = (subject: TrialSubject): string => join(subject.dir, "agent-starts.json");
const healthyPath = (subject: TrialSubject): string => join(subject.dir, "agent-healthy.json");

const StartSchema = z.object({ at: z.number(), pid: z.number(), clean: z.boolean().optional() });
// The recent starts of one release, newest last.
const StartLedgerSchema = z.object({ version: z.string(), starts: z.array(StartSchema) });
export type StartLedger = z.infer<typeof StartLedgerSchema>;
// The release that has stayed up for HEALTHY_AFTER_MS, and since when.
const HealthySchema = z.object({ version: z.string(), since: z.number() });

// A start of `version`: the ledger of another release starts over, and starts older than the window are forgotten.
export const withStart = (ledger: StartLedger | undefined, version: string, pid: number, now: number): StartLedger => ({
    version,
    starts: [...(ledger?.version === version ? ledger.starts.filter((start) => now - start.at < HEALTHY_AFTER_MS) : []), { at: now, pid }],
});

// The start `pid` made ended because somebody or something asked it to (a stop, a restart, an upgrade, nothing left to
// serve), which is not a crash.
export const withCleanExit = (ledger: StartLedger, pid: number): StartLedger => ({
    ...ledger,
    starts: ledger.starts.map((start) => (start.pid === pid ? { ...start, clean: true } : start)),
});

// Whether the ledger's release is crash-looping: not the release that proved itself, and started CRASH_LOOP_STARTS
// times inside the window without one of them having ended cleanly (the start asking counts, since it has not).
export const crashLooping = (ledger: StartLedger, healthy: string | undefined, now: number): boolean =>
    ledger.version !== healthy &&
    ledger.starts.filter((start) => start.clean !== true && now - start.at < HEALTHY_AFTER_MS).length >= CRASH_LOOP_STARTS;

// No file is no history, and a torn one is treated the same: it starts the count over.
const readLedger = async (subject: TrialSubject): Promise<StartLedger | undefined> => await readJsonIfExists(startsPath(subject), StartLedgerSchema);
const readHealthyVersion = async (subject: TrialSubject): Promise<string | undefined> => (await readJsonIfExists(healthyPath(subject), HealthySchema))?.version;
const writeLedger = async (subject: TrialSubject, ledger: StartLedger): Promise<void> => await writeFileAtomic(startsPath(subject), JSON.stringify(ledger));

// The agent `pid` was stopped on purpose, recorded by whoever stopped it: on Windows a stop ends the process without
// running any of its handlers, so the agent could never say so itself, and every restart would read as a crash.
export const recordStopped = async (pid: number, subject: TrialSubject = AGENT): Promise<void> => {
    const ledger = await readLedger(subject);
    if (ledger !== undefined) {
        // allow(silent-catch): a stop left unrecorded counts as one crash of three, never as a reason to fail the stop
        await writeLedger(subject, withCleanExit(ledger, pid)).catch(() => undefined);
    }
};

const previousOf = (target: string): string => `${target}.previous`;

// The file effects of putting a kept copy back and of dropping it, behind one seam so their order is asserted without a
// disk, a file a running process holds included. `rename` throws for a source that is not there.
export interface KeptCopyIo {
    readonly exists: (path: string) => boolean;
    readonly rename: (from: string, to: string) => Promise<void>;
    readonly vacate: (path: string) => Promise<void>;
    readonly now: () => number;
}

const REAL_KEPT_COPY_IO: KeptCopyIo = { exists: existsSync, rename, vacate, now: Date.now };

// One piece back: the current one set aside (swept at the next start, release.ts), the kept one in its place. A
// failure puts the current one back, so the path is never left empty for a supervisor to start nothing from. The aside
// name is a new one each time: the binary set aside by an earlier rollback may still be running (the launcher is
// shared with the keyring's session), and Windows refuses to replace a running executable's file.
export const putBack = async (target: string, io: KeptCopyIo = REAL_KEPT_COPY_IO): Promise<void> => {
    if (!io.exists(previousOf(target))) {
        return;
    }
    const aside = io.exists(target) ? asideOf(target, io.now()) : undefined;
    if (aside !== undefined) {
        await io.rename(target, aside);
    }
    try {
        await io.rename(previousOf(target), target);
    } catch (error) {
        if (aside !== undefined) {
            await io.rename(aside, target);
        }
        throw error;
    }
};

// The copies kept to undo an update, dropped once the new agent has proved itself; answers how many there were. A copy
// a running process still holds (the launcher is shared with the keyring's session) is moved aside for bin/'s sweep
// rather than failing the drop. Never the keyring's own `.previous`, which is `keyring upgrade`'s.
export const dropKeptCopies = async (binaries: readonly string[], io: KeptCopyIo = REAL_KEPT_COPY_IO): Promise<number> => {
    const kept = binaries.map(previousOf).filter((path) => io.exists(path));
    await Promise.all(kept.map(async (path) => await io.vacate(path)));
    return kept.length;
};

// The kept binaries back in place, and the release recorded as skipped. Answers whether the agent's binary is the
// previous one now.
const rollBack = async (subject: TrialSubject, version: string, log: Log): Promise<boolean> => {
    try {
        for (const binary of [...subject.beside, subject.agent]) {
            // in order, the one its supervisor starts last
            await putBack(binary);
        }
    } catch (error) {
        log(`the agent ${version} keeps stopping, but the one before it could not be put back (${errorMessage(error)}).`);
        return false;
    }
    try {
        await subject.skip(version);
    } catch (error) {
        log(`could not record ${version} as skipped (${errorMessage(error)}); an upgrade may offer it again.`);
    }
    log(
        `the agent ${version} stopped ${CRASH_LOOP_STARTS} times within ${HEALTHY_AFTER_MS / 60_000} minutes of starting, so the one it replaced is back in its place. ${version} is skipped here until a newer release is published.`,
    );
    return true;
};

// Once this release has proved itself: remember it, drop the copies kept to undo its update, and lift a skip that named
// it (somebody installed it on purpose, and it held). Best-effort: a marker that did not land costs only the drop.
const markHealthy = async (subject: TrialSubject, version: string, since: number, log: Log): Promise<void> => {
    try {
        await proven(subject, version, since, log);
    } catch (error) {
        log(`could not record the agent ${version} as healthy (${errorMessage(error)}).`);
    }
};

const proven = async (subject: TrialSubject, version: string, since: number, log: Log): Promise<void> => {
    await writeFileAtomic(healthyPath(subject), JSON.stringify({ version, since }));
    if ((await dropKeptCopies([...subject.beside, subject.agent])) > 0) {
        log(
            `the agent ${version} has run for ${HEALTHY_AFTER_MS / 60_000} minutes, so the copy of the one before it, kept to undo this update, is dropped.`,
        );
    }
    await subject.unskip(version);
};

// What a running agent does with its trial: end it cleanly on a deliberate exit, and prove itself after the window.
export interface Trial {
    readonly clean: () => Promise<void>;
    // Starts the window's clock; the answer stops it.
    readonly prove: (log: Log) => () => void;
}

const INERT: Trial = { clean: async () => await Promise.resolve(), prove: () => () => undefined };

// Whether the copy kept of the agent before `version` is to go back now.
const givenUpOn = async (subject: TrialSubject, ledger: StartLedger, now: number): Promise<boolean> =>
    crashLooping(ledger, await readHealthyVersion(subject), now) && existsSync(previousOf(subject.agent));

// The start of the resident agent, before it claims anything: recorded, and when it is the third of a crash loop, the
// previous agent is put back instead ("restored", after which this process exits for its supervisor to start that one).
// Only the installed agent of a released build takes part: a build from source has no previous to go back to.
export const beginTrial = async (log: Log, subject: TrialSubject = AGENT, version: string = MACHINE_VERSION): Promise<Trial | "restored"> => {
    if (!subject.runsHere() || version === DEV_VERSION) {
        return INERT;
    }
    const startedAt = Date.now();
    const ledger = withStart(await readLedger(subject), version, process.pid, startedAt);
    try {
        await writeLedger(subject, ledger);
    } catch (error) {
        log(`could not record this start (${errorMessage(error)}); a crash loop of this release goes unnoticed until it can.`);
    }
    if ((await givenUpOn(subject, ledger, startedAt)) && (await rollBack(subject, version, log))) {
        return "restored";
    }
    return {
        clean: async () => await recordStopped(process.pid, subject),
        prove: (say) => {
            const timer = setTimeout(() => void markHealthy(subject, version, startedAt, say), HEALTHY_AFTER_MS);
            timer.unref();
            return () => clearTimeout(timer);
        },
    };
};

// The upgrade pass's half: an installed agent crash-looping right now is put back before anything else is decided, so
// the pass works from the agent that held. Its supervisor, restarting it anyway, starts the restored one.
export const rollBackIfCrashLooping = async (log: Log): Promise<boolean> => {
    const ledger = await readLedger(AGENT);
    if (ledger === undefined || installedBuild() !== ledger.version) {
        return false;
    }
    return (await givenUpOn(AGENT, ledger, Date.now())) && (await rollBack(AGENT, ledger.version, log));
};
