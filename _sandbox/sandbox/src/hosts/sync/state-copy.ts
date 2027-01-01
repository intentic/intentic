import { startPeriodic } from "@intentic/base/async";
import type { DeviceReport } from "@intentic/sandbox-contract/schemas/devices";
import { STATE_COPY_EVERY_MS, type StateCopyStatus, type SyncStateCopy } from "@intentic/sandbox-contract/sync/state-copy";
import { opt } from "../../opt.js";
import type { ReadText } from "../../system/resources/cgroup.js";

/* WHEN THE COMPUTERS MAY COPY THIS SANDBOX'S OWN STATE (2026-12-26; the contract's sync/state-copy.ts says what the copy
   is). Every computer that syncs /work used to read the whole of .intentic here on a clock of its own, however busy the
   disk was, for a copy nobody had asked for. Now the setting is a person's, and the time is judged here, where the disk
   is: a copy is due ten minutes after the last one was made, and is offered on the change signal (sync-changes.ts) only
   while the disk is quiet. One that comes due under pressure waits for as long as the pressure lasts; it is never made
   anyway.

   QUIET is the kernel's own word (PSI, `full`: the share of time in which nothing here could run for waiting on the
   disk), below QUIET_PERCENT on all three of its averages. The five-minute one is what makes it "for a longer time": it
   carries no memory of ours, so it is right again straight after a daemon restart, and the heavier the load was, the
   longer it takes to fall. Ten is half of what the memory room calls a busy disk (20 over a minute). Over six days of
   this repository's own sandbox (8,740 minute readings, 2026-12-20 to 26) it held 59% of the time, 49% on its working
   days: a copy could be made 92 times a day there, of 144 at most, usually 11 minutes apart and at worst 3 hours; and
   the disk turned busy within three minutes of one 9% of the time, against 25% of any minute. A kernel that keeps no
   such figure is taken as quiet, since nothing would ever call it so. */

const QUIET_PERCENT = 10;
const PRESSURE_FILES = ["/sys/fs/cgroup/io.pressure", "/proc/pressure/io"] as const;

// How often the disk is looked at while the copy is on: one small kernel file, and nothing at all while it is off.
const LOOK_EVERY_MS = 30_000;
// A daemon that has just started waits for the computers' reports, which say which copy each made last.
const WARMUP_MS = 60_000;

const AVG_RE = /avg\d+=([0-9.]+)/gu;

/** Whether an io.pressure file says the disk has been quiet: `full` below the line over ten seconds, one minute and five. */
export const diskQuiet = (pressure: string | undefined): boolean => {
    if (pressure === undefined) {
        return true;
    }
    const full = pressure.split("\n").find((line) => line.startsWith("full"));
    if (full === undefined) {
        return true;
    }
    for (const match of full.matchAll(AVG_RE)) {
        if (!(Number(match[1]) < QUIET_PERCENT)) {
            return false;
        }
    }
    return true;
};

const maxMadeRun = (reports: readonly DeviceReport[]): number | undefined => {
    let best: number | undefined;
    for (const report of reports) {
        for (const pairing of report.pairings) {
            const run = pairing.stateCopy?.run;
            if (run !== undefined && (best === undefined || run > best)) {
                best = run;
            }
        }
    }
    return best;
};

// The copy as it stands: the last one that came due, when a computer was first seen to have made it, and since when the
// disk has been holding one back.
export interface StateCopyTurn {
    readonly run?: number;
    readonly madeAt?: number;
    readonly waitingSince?: number;
    // The copy to make now; absent while the disk is not quiet.
    readonly offered?: number;
}

/** The next step: `made` is the highest copy any computer reports to have made. */
export const nextTurn = (turn: StateCopyTurn, { now, made, quiet }: { readonly now: number; readonly made: number | undefined; readonly quiet: boolean }): StateCopyTurn => {
    // A computer knowing a later copy than this run does is a daemon that restarted: it carries on from there.
    const resumed = made !== undefined && made > (turn.run ?? 0);
    const run = resumed ? made : turn.run;
    // Never in the future: its number was another run's clock, and that clock may have been wrong.
    const madeAt = resumed ? Math.min(made, now) : (turn.madeAt ?? (run !== undefined && made === run ? now : undefined));
    const due = run === undefined || (madeAt !== undefined && now - madeAt >= STATE_COPY_EVERY_MS);
    if (!quiet) {
        // Held back only where there is one to make: due, or offered before and made by nobody yet.
        return { ...opt("run", run), ...opt("madeAt", madeAt), ...opt("waitingSince", due || madeAt === undefined ? (turn.waitingSince ?? now) : undefined) };
    }
    // Offered until the next one, so a computer that was away makes it when it is back.
    const next = due ? Math.max(now, (run ?? 0) + 1) : run;
    return { ...opt("run", next), ...opt("offered", next), ...opt("madeAt", due ? undefined : madeAt) };
};

export interface StateCopyDeps {
    // The setting, and whether the file it stands in could be read.
    readonly load: () => Promise<{ readonly settings: { readonly stateCopy: boolean }; readonly unreadable: boolean }>;
    readonly reports: () => Promise<readonly DeviceReport[]>;
    readonly read: ReadText;
    // What the computers are told from now on (sync-changes.ts).
    readonly say: (said: SyncStateCopy) => void;
    // A copy began or stopped waiting for the disk: the page that shows it reads again.
    readonly changed: () => void;
    readonly warn: (error: unknown) => void;
    readonly now: () => number;
}

export interface StateCopy {
    readonly status: () => StateCopyStatus;
    // Told how to hear that the settings changed, however that came about; the setting is read at once whenever it does.
    readonly start: (onSettings: (listener: () => void) => () => void) => () => void;
}

export const createStateCopy = (deps: StateCopyDeps): StateCopy => {
    let turn: StateCopyTurn = {};
    let rounds: { readonly dispose: () => void } | undefined;
    // Counts the times the setting was read, so an answer that comes in late never undoes a newer one.
    let readings = 0;
    // Remembers which PSI file exists on this kernel so 30 s ticks skip a guaranteed-ENOENT read on systems using /proc/pressure/io.
    let pressurePath: (typeof PRESSURE_FILES)[number] | undefined;
    const readPressure = async (): Promise<string | undefined> => {
        if (pressurePath !== undefined) {
            const text = await deps.read(pressurePath);
            if (text !== undefined) {
                return text;
            }
            pressurePath = undefined;
        }
        const first = await deps.read(PRESSURE_FILES[0]);
        if (first !== undefined) {
            pressurePath = PRESSURE_FILES[0];
            return first;
        }
        const second = await deps.read(PRESSURE_FILES[1]);
        if (second !== undefined) {
            pressurePath = PRESSURE_FILES[1];
        }
        return second;
    };
    const look = async (stopped: AbortSignal): Promise<void> => {
        const [reports, pressure] = await Promise.all([deps.reports(), readPressure()]);
        if (stopped.aborted) {
            return;
        }
        const waited = turn.waitingSince;
        turn = nextTurn(turn, { now: deps.now(), made: maxMadeRun(reports), quiet: diskQuiet(pressure) });
        deps.say({ wanted: true, ...opt("run", turn.offered) });
        if (waited !== turn.waitingSince) {
            deps.changed();
        }
    };
    const stop = (): void => {
        rounds?.dispose();
        rounds = undefined;
        turn = {};
    };
    const follow = async (warmupMs: number): Promise<void> => {
        const reading = ++readings;
        const { settings, unreadable } = await deps.load();
        // A file nobody can read says nothing either way: what stood stands.
        if (unreadable || reading !== readings) {
            return;
        }
        if (!settings.stateCopy) {
            stop();
            deps.say({ wanted: false });
            return;
        }
        if (rounds === undefined) {
            deps.say({ wanted: true });
            // allow(product-polling): the kernel announces no end of disk pressure; one look reads one small kernel file, and only while a person has the copy on.
            rounds = startPeriodic({ warmupMs, everyMs: LOOK_EVERY_MS, run: look, onError: deps.warn });
        }
    };
    return {
        status: () => opt("waitingSince", turn.waitingSince),
        start: (onSettings) => {
            const unsubscribe = onSettings(() => void follow(0).catch(deps.warn));
            void follow(WARMUP_MS).catch(deps.warn);
            return () => {
                unsubscribe();
                readings += 1;
                stop();
            };
        },
    };
};
