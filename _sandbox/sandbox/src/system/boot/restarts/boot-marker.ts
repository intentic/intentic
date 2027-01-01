import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { errnoCode, errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { writeFileAtomic, writeFileAtomicSync } from "@intentic/base/fs";
import { type RestartIntent, RestartIntentSchema } from "@intentic/sandbox-contract/schemas/restart-intent";
import { z } from "zod";
import type { Logger } from "pino";
import { opt } from "../../../opt.js";
import { type LastingIdentity, lastingIdentity, processIdentity, sameProcess } from "@intentic/base/proc-stat";
import { readJsonMarkerSync } from "../../../store/plain-files/json-marker.js";
import { buildInfo, buildText } from "../build-info.js";
import { bootHistoryDocument } from "./boot-history.js";
import { pruneDiagnosticReports } from "./diagnostic-reports.js";
import { type Assembled, collectPostMortem, notePostMortem, postMortemForRecord, type PostMortemSources } from "./post-mortem.js";
import {
    describePreviousRun,
    type EndedRun,
    endedUncleanly,
    type EndFacts,
    type PreviousRun,
    previousRunOf,
    readRestartIntent,
    removeRestartIntent,
    RESTART_INTENT_FILE,
    type RestartRecord,
    RESTARTS_FILE,
    RESTARTS_KEPT,
} from "./restart-record.js";

// Marker file for whether the daemon exited cleanly. Boot writes "running" and any exit rewrites it synchronously, a
// deliberate stop with its signal and initiator; a marker still saying "running" at the next boot means the previous
// process was killed without warning. Read while a daemon is up, it says "running": that run. Each write replaces the
// file whole: a kill in the middle of one would otherwise leave a torn marker, which reads as a first boot and so hides
// exactly the death it is there to report.
// The host reads it too: `ic` takes `startedAt` off it to count a daemon's restarts (_hosts/ic/src/sandbox/probation.blood)
// and reads nothing else, so fields can be added; held to this file's name and shape by system/host-files.test.ts.

export const MARKER_FILE = "daemon-exit.json";

export interface ExitMarker extends LastingIdentity, EndedRun {
    // PID 1's start, by which the next boot tells a daemon restart from a container restart.
    readonly containerStartTicks?: number;
}

// Diagnostic reports --report-on-fatalerror (and --report-on-signal) write next to the logs, named report.<date>.<time>.<pid>.<thread>.<sequence>.json
// (report.20261123.225125.111.0.001.json). 2026-11-23: the match here wanted `.<pid>.0.json`, a name Node never writes,
// so a daemon that ran out of heap was filed as "killed without warning, nothing on file names the hand" with its
// report lying beside the log. A pid comes round again (the daemon is pid 111 in every container it boots in), so a
// report is the run's only when its own header names that pid and a dump at or after the run's start.
const REPORT_NAME = /^report\.\d+\.\d+\.(\d+)\.\d+\.\d+\.json$/u;

// A report netd asked for with SIGUSR2 before killing a stuck daemon (netd's evidence.blood) is no fatal error: its header's
// trigger is "Signal", and the stuck kill is named from netd-kills.jsonl instead. A report the kill cut short does not
// parse, but its header was written first.
const SIGNAL_TRIGGER = /"trigger"\s*:\s*"Signal"/u;

const ReportOnDisk = z.looseObject({
    header: z.looseObject({
        processId: z.number(),
        dumpEventTimeStamp: z.coerce.number(),
        event: z.string().optional(),
        trigger: z.string().optional(),
    }),
    javascriptHeap: z.looseObject({ totalMemory: z.number().optional() }).optional(),
});

interface FatalReports {
    readonly names: string[];
    // What the newest report says killed the process, in Node's words, with the heap it held then.
    readonly event?: string;
}

type ReportRead = { readonly report?: z.infer<typeof ReportOnDisk>; readonly signal: boolean };

const readReport = (path: string): ReportRead => {
    let text: string;
    try {
        // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
        text = readFileSync(path, "utf8");
    } catch {
        return { signal: false };
    }
    try {
        const parsed = ReportOnDisk.safeParse(JSON.parse(text));
        return parsed.success ? { report: parsed.data, signal: parsed.data.header.trigger === "Signal" } : { signal: false };
    } catch {
        // a report cut short is still told by the header it begins with
        return { signal: SIGNAL_TRIGGER.test(text.slice(0, 4096)) };
    }
};

const eventOf = (report: z.infer<typeof ReportOnDisk>): string | undefined => {
    const { event } = report.header;
    const heap = report.javascriptHeap?.totalMemory;
    return event === undefined ? undefined : heap === undefined ? event : `${event} (its heap at ${sizeLabel(heap)})`;
};

const fatalReports = (dir: string, pid: number, startedAt: number): FatalReports => {
    let named: string[];
    try {
        // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
        named = readdirSync(dir).filter((name) => REPORT_NAME.exec(name)?.[1] === String(pid));
    } catch {
        return { names: [] };
    }
    const ours = named
        .map((name) => ({ name, ...readReport(join(dir, name)) }))
        .filter(({ signal }) => !signal)
        // A report that cannot be read still names this pid; one that can is held to its own pid and time.
        .filter(({ report }) => report === undefined || (report.header.processId === pid && report.header.dumpEventTimeStamp >= startedAt))
        .toSorted((a, b) => a.name.localeCompare(b.name));
    const newest = ours.findLast(({ report }) => report !== undefined)?.report;
    const event = newest === undefined ? undefined : eventOf(newest);
    return { names: ours.map(({ name }) => name), ...opt("event", event) };
};

// Whether this process found the previous run dead without its exit hook having run: set by claimBootMarker, read by
// what is worth checking only after such a death (the conversation database's integrity, conversations-db.ts).
let previousDied = false;

export const previousRunDied = (): boolean => previousDied;

// The one stop under way (daemon-stop.ts announceStop), for the exit marker to record: absent means the process ended
// without going through the stop, which the next boot reads as a crash.
interface NotedStop {
    readonly signal?: string;
    readonly reason: string;
}

let noted: NotedStop | undefined;

export const noteStop = (stop: NotedStop): void => {
    noted = stop;
};

/** Test seam: forgets the noted stop. */
export const resetStopNoted = (): void => {
    noted = undefined;
};

// Writes this run's marker, once it claimed one; nothing for a run that did not.
let writeOwn: ((asleep: string | undefined) => void) | undefined;

/**
 * (2026-12-24) This run is about to be suspended with its memory (system/sleep/suspend.ts), and may never run again: a
 * snapshot the provider dropped boots cold. Its marker says it stopped gracefully, and why, so that boot reads a sleep
 * rather than a kill nobody announced. Answers the undo, for the run that did wake: it is running again.
 */
export const markAsleep = (reason: string): (() => void) => {
    writeOwn?.(reason);
    return () => writeOwn?.(undefined);
};

// How the run before this one ended (restart-record.ts), for what tells an agent what a restart cost it.
let lastPrevious: PreviousRun | undefined;

/** How the run before this one ended, once this run claimed the marker; undefined for a daemon that did not. */
export const previousRun = (): PreviousRun | undefined => lastPrevious;

// Left in /tmp by every boot: a later boot that cannot find it knows /tmp was emptied since (a recreated container),
// which a restart that only restarted the container does not do.
const TMP_MARKER = join(tmpdir(), ".intentic-daemon-run");

interface ClaimOptions {
    readonly now?: number;
    readonly tmpMarker?: string;
    // Where an unclean stop's post-mortem reads the kernel's log and the memory records; a test hands its own.
    readonly postMortem?: PostMortemSources;
}

// Whether the container restarted since the previous run: its PID 1 is no longer the process it was.
const containerRestarted = (previous: ExitMarker | undefined): boolean | undefined =>
    previous?.containerStartTicks === undefined ? undefined : !sameProcess({ pid: 1, startTimeTicks: previous.containerStartTicks, ...opt("bootId", previous.bootId) });

// Whether /tmp was emptied since the previous run; unknown on a first boot, and for a run from before the marker.
const tmpCleared = (previous: ExitMarker | undefined, tmpMarker: string): boolean | undefined => {
    if (previous?.containerStartTicks === undefined) {
        return undefined;
    }
    // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
    return !existsSync(tmpMarker);
};

// Held only to what every marker this module ever wrote carries, and the rest taken as written: a marker refused for
// one odd field would hide how the previous run ended, which is all it is there to say.
const ExitMarkerOnDisk = z.looseObject({ state: z.enum(["running", "exited"]), pid: z.number(), startedAt: z.number() });

// First boot, or an unreadable marker: nothing to report either way. Read synchronously, as the claim is.
const readMarker = (path: string): ExitMarker | undefined =>
    // SAFETY: only this module writes the file, always whole as an ExitMarker, and the fields every reader needs are checked.
    readJsonMarkerSync(path, ExitMarkerOnDisk) as ExitMarker | undefined;

// The post-mortem of an unclean end (post-mortem.ts), read here so the restart record carries it and its sentence names
// the cause. `logsDir` is <historyRoot>/logs (seams/logs-root.ts), so boot-history.json is beside it. Never throws: a
// boot that cannot draw one still files how the run ended, as before.
const postMortemOf = (logsDir: string, logger: Logger, run: PreviousRun, marker: ExitMarker | undefined, now: number, sources: PostMortemSources | undefined): Assembled | undefined => {
    try {
        return collectPostMortem(
            logsDir,
            join(dirname(logsDir), bootHistoryDocument.path),
            {
                ended: run.ended,
                ...opt("pid", marker?.pid),
                ...opt("startedAt", marker?.startedAt),
                // Only a run that exited wrote when: a killed one left its marker saying "running".
                ...opt("endedAt", marker?.state === "exited" ? marker.endedAt : undefined),
            },
            now,
            sources,
        );
    } catch (error) {
        logger.warn({ reason: errorMessage(error) }, "boot: the post-mortem of the previous run could not be drawn, so its end is filed unnamed");
        return undefined;
    }
};

// Says how the previous run ended, in one line beside this run's build, and files it in restarts.jsonl; the intent
// left for that stop is spent here. Never throws.
const reportPreviousRun = (logsDir: string, logger: Logger, previous: ExitMarker | undefined, now: number, tmpMarker: string, sources?: PostMortemSources): void => {
    const fatal: FatalReports = previous?.state === "running" ? fatalReports(logsDir, previous.pid, previous.startedAt) : { names: [] };
    const reports = fatal.names;
    const facts: EndFacts = {
        marker: previous,
        intent: readRestartIntent(logsDir),
        now,
        fatalReports: reports,
        ...opt("fatalError", fatal.event),
        ...opt("containerRestarted", containerRestarted(previous)),
        ...opt("tmpCleared", tmpCleared(previous, tmpMarker)),
    };
    const plain = previousRunOf(facts);
    const found = postMortemOf(logsDir, logger, plain, previous, now, sources);
    notePostMortem(logsDir, found?.postMortem);
    const run =
        found === undefined ? plain : previousRunOf({ ...facts, postMortem: postMortemForRecord(found.postMortem), ...opt("namedEnding", found.namedEnding) });
    lastPrevious = run;
    previousDied = previous?.state === "running";
    const build = buildInfo();
    const fields = {
        build,
        previous: run,
        // Not `pid`, the logger's own base field names this process; reusing it would mislabel the dead run's pid.
        ...opt("diedPid", previousDied ? previous?.pid : undefined),
        ...opt("startedAt", previousDied && previous !== undefined ? new Date(previous.startedAt).toISOString() : undefined),
        ...opt("fatalReports", reports.length > 0 ? reports : undefined),
    };
    const message = `daemon ${buildText(build)} starting; previous run ended: ${describePreviousRun(run)}`;
    // A death nobody announced is the news; one an initiator announced first, or a stop that went wrong, is worth a look.
    const died = run.ended === "crashed" || (endedUncleanly(run.ended) && run.ended !== "unknown");
    if (died && run.intent === undefined) {
        logger.error(fields, message);
    } else if (died || run.ended === "exited") {
        logger.warn(fields, message);
    } else {
        logger.info(fields, message);
    }
    try {
        // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
        mkdirSync(logsDir, { recursive: true });
        appendRestart(logsDir, { at: new Date(now).toISOString(), boot: { pid: process.pid, version: build.version, ...opt("commit", build.commit) }, previous: run });
        removeRestartIntent(logsDir);
    } catch (error) {
        // A history root that cannot be written still boots, as with the marker.
        logger.warn({ reason: errorMessage(error), logsDir }, "boot: this restart could not be filed in restarts.jsonl");
    }
};

// Reads the previous run's fate, says how it ended, and claims the marker for this run. Never throws: a sandbox that
// cannot write its marker still runs, just with worse forensics.
// `claimed`: this run took the marker, which is to say it owns the history root (a live daemon's left alone is not).
export const claimBootMarker = (
    logsDir: string,
    logger: Logger,
    options: ClaimOptions = {},
): { readonly claimed: boolean; readonly markExited: (code: number) => void } => {
    const path = join(logsDir, MARKER_FILE);
    const now = options.now ?? Date.now();
    const tmpMarker = options.tmpMarker ?? TMP_MARKER;
    const previous = readMarker(path);
    // Not a death: a live daemon owns this history root; leave its marker alone and claim nothing.
    if (previous?.state === "running" && sameProcess(previous)) {
        logger.warn({ ownerPid: previous.pid, logsDir }, "another live daemon owns this history root, leaving its boot marker alone");
        // Nor is the restart on file this process's to explain: the resume pass reads no post-mortem here.
        notePostMortem(logsDir, undefined);
        return { claimed: false, markExited: () => undefined };
    }
    reportPreviousRun(logsDir, logger, previous, now, tmpMarker, options.postMortem);
    // Read above; past this boot only the newest are worth their room.
    pruneDiagnosticReports(logsDir);
    try {
        // Only that it is there is ever read (tmpCleared), so one the previous run left stands as it is. Made exclusively:
        // /tmp is the agents' too, and a link planted at the name fails this write instead of aiming root's write elsewhere.
        // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
        writeFileSync(tmpMarker, String(process.pid), { flag: "wx", mode: 0o644 });
    } catch (error) {
        // Without it the next boot cannot tell whether /tmp was emptied, and says nothing about it.
        if (errnoCode(error) !== "EEXIST") {
            logger.debug({ reason: errorMessage(error), tmpMarker }, "boot: the /tmp marker could not be written");
        }
    }
    const write = (marker: ExitMarker): void => {
        try {
            // allow(daemon-sync-io): at boot, in the exit hook, where nothing can be awaited, and as the machine is suspended, which must find it written
            mkdirSync(logsDir, { recursive: true });
            // allow(daemon-sync-io): as above
            writeFileAtomicSync(path, JSON.stringify(marker));
        } catch {
            // Best-effort: a failed write is not surfaced.
        }
    };
    const identity = lastingIdentity();
    if (identity === undefined) {
        return { claimed: true, markExited: () => undefined };
    }
    const build = buildInfo();
    const running: ExitMarker = {
        state: "running",
        ...identity,
        startedAt: now,
        version: build.version,
        ...opt("commit", build.commit),
        ...opt("containerStartTicks", processIdentity(1)?.startTimeTicks),
    };
    write(running);
    writeOwn = (asleep) =>
        write(asleep === undefined ? running : { ...running, state: "exited", endedAt: Date.now(), exitCode: 0, graceful: true, stopReason: asleep });
    return {
        claimed: true,
        markExited: (code) => {
            const stop = noted;
            write({
                ...running,
                state: "exited",
                endedAt: Date.now(),
                exitCode: code,
                graceful: stop !== undefined,
                ...opt("signal", stop?.signal),
                ...opt("stopReason", stop?.reason),
            });
        },
    };
};

type WrittenIntent = Omit<RestartIntent, "at"> & { readonly at?: string };

// Held to the contract's RestartIntentSchema on the way out, so a writer that names an initiator or an action the
// readers do not have fails here, naming it, instead of leaving a file the next boot reads as someone unknown.
const intentText = (intent: WrittenIntent): string => `${JSON.stringify(RestartIntentSchema.parse({ ...intent, at: intent.at ?? new Date().toISOString() }))}\n`;

/** Writes the intent, replacing any earlier one; synchronous, for the stop already under way (daemon-stop.ts). */
export const writeRestartIntent = (logsDir: string, intent: WrittenIntent): void => {
    const text = intentText(intent);
    // allow(daemon-sync-io): the stop's first step; a kill can cut whatever follows it short, and this file must be down by then
    mkdirSync(logsDir, { recursive: true });
    // allow(daemon-sync-io): as above
    writeFileAtomicSync(join(logsDir, RESTART_INTENT_FILE), text);
};

/** The same for a restart only asked for so far, while the daemon still serves: await it before asking for the restart. */
export const fileRestartIntent = async (logsDir: string, intent: WrittenIntent): Promise<void> =>
    await writeFileAtomic(join(logsDir, RESTART_INTENT_FILE), intentText(intent));

/**
 * Appends one boot's record, keeping the newest RESTARTS_KEPT. Synchronous, as the boot marker is: claimBootMarker files
 * it from prepareDaemonProcess, which runs before the boot awaits anything.
 */
const appendRestart = (logsDir: string, record: RestartRecord): void => {
    const path = join(logsDir, RESTARTS_FILE);
    let kept: string[] = [];
    try {
        // allow(daemon-sync-io): boot-only, inside the marker claim, before the daemon serves anything
        kept = readFileSync(path, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .slice(-(RESTARTS_KEPT - 1));
    } catch (error) {
        // None yet is the first record; anything else is the caller's to report.
        undefinedIfMissing(error);
    }
    // allow(daemon-sync-io): boot-only, as the read above
    writeFileAtomicSync(path, `${[...kept, JSON.stringify(record)].join("\n")}\n`);
};
