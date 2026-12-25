import { resolve } from "node:path";
import { checkProject, type CheckPlacement, findTsconfig, type RunEnv, type RunLimits } from "./checker.js";
import type { DiagReport } from "./report.js";

// Asking side the sandbox's post-edit hook imports; no resident service, every ask runs the compiler to completion.
// Single-flight per project (and per placement): a burst of asks pools into one run plus one trailing rerun for what
// queued.
// Pulls in only node builtins; the compiler runs in the spawned process, not this one's heap.

export type { CheckPlacement, RunEnv, RunLimits } from "./checker.js";
export type { Diagnostic, DiagReport, Unavailable } from "./report.js";

export interface DiagnoseOptions {
    readonly files: readonly string[];
    // Set when `files` name a tree view this process isn't standing in; the compiler is entered into it.
    readonly placement?: CheckPlacement;
    // How long each compiler run may take and what queue it starts behind; left out, the post-edit hook's 30 s, unqueued. A
    // burst pooled into one run takes the limits of the ask that started it.
    readonly limits?: RunLimits;
    // Laid over this process's environment for the compiler (checker.ts RunEnv): the sandbox's post-edit hook stamps the
    // conversation whose edit is checked. ONE RUN, ONE OWNER: a burst pooled into one run is charged to the ask that
    // started it, and the trailing rerun to the first ask that queued for it, never split, since a process has one
    // environment. Pooling is kept, rather than a run per asker, because one compiler run is the memory peak.
    readonly env?: RunEnv;
}

interface QueuedAsk {
    readonly files: Set<string>;
    readonly env: RunEnv | undefined;
    readonly answer: PromiseWithResolvers<DiagReport>;
}

// The projects being checked right now, each with the ask that runs when its check ends, if one came meanwhile.
const flights = new Map<string, QueuedAsk | undefined>();

// Placement objects are per-turn; two placements are two namespaces even with the same tsconfig path.
const placementIds = new WeakMap<CheckPlacement, number>();
let nextPlacementId = 1;
const flightKey = (tsconfig: string, placement: CheckPlacement | undefined): string => {
    if (placement === undefined) {
        return tsconfig;
    }
    let id = placementIds.get(placement);
    if (id === undefined) {
        id = nextPlacementId;
        nextPlacementId += 1;
        placementIds.set(placement, id);
    }
    return `${tsconfig}\0${id}`;
};

const runPooled = async (
    tsconfig: string,
    key: string,
    placement: CheckPlacement | undefined,
    files: readonly string[],
    limits: RunLimits | undefined,
    env: RunEnv | undefined,
): Promise<DiagReport> => {
    flights.set(key, undefined);
    try {
        return await checkProject(tsconfig, files, placement, limits, env);
    } finally {
        // Whatever became of this run: a project left marked in flight would answer no later ask.
        const queued = flights.get(key);
        if (queued === undefined) {
            flights.delete(key);
        } else {
            queued.answer.resolve(runPooled(tsconfig, key, placement, [...queued.files], limits, queued.env));
        }
    }
};

const checkCoalesced = (
    tsconfig: string,
    files: readonly string[],
    placement: CheckPlacement | undefined,
    limits: RunLimits | undefined,
    env: RunEnv | undefined,
): Promise<DiagReport> => {
    const key = flightKey(tsconfig, placement);
    if (!flights.has(key)) {
        return runPooled(tsconfig, key, placement, files, limits, env);
    }
    let queued = flights.get(key);
    if (queued === undefined) {
        queued = { files: new Set(), env, answer: Promise.withResolvers() };
        flights.set(key, queued);
    }
    for (const file of files) {
        queued.files.add(file);
    }
    return queued.answer.promise;
};

// A pooled run answers for the union of files asked; slice each asker's report to its own files.
const sliceFor = (report: DiagReport, files: readonly string[]): DiagReport => {
    const asked = new Set(files.map((file) => resolve(file)));
    return {
        diagnostics: report.diagnostics.filter((d) => asked.has(resolve(d.file))),
        unavailable: report.unavailable.filter((u) => asked.has(resolve(u.file))),
    };
};

// Diagnostics for `files`, or undefined if none of them sit under a tsconfig project.
// A report distinguishes verdicts from refusals per file.
export const diagnose = async (options: DiagnoseOptions): Promise<DiagReport | undefined> => {
    const byProject = new Map<string, string[]>();
    for (const file of options.files) {
        const tsconfig = findTsconfig(file);
        if (tsconfig === undefined) {
            continue;
        }
        const group = byProject.get(tsconfig) ?? [];
        group.push(file);
        byProject.set(tsconfig, group);
    }
    if (byProject.size === 0) {
        return undefined;
    }
    const reports = await Promise.all(
        [...byProject.entries()].map(([tsconfig, files]) => checkCoalesced(tsconfig, files, options.placement, options.limits, options.env).then((r) => sliceFor(r, files))),
    );
    return {
        diagnostics: reports.flatMap((r) => r.diagnostics),
        unavailable: reports.flatMap((r) => r.unavailable),
    };
};
