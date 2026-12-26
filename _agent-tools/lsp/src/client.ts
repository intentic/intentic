import { resolve } from "node:path";
import { type CheckPlacement, checkProject, type ProjectCheck, type RunEnv, type RunLimits, type RunSite } from "./checker.js";
import { type Project, projectsOf } from "./project.js";
import type { Diagnostic, DiagReport } from "./report.js";

// Asking side the sandbox's turn-end check imports, and `lsp diag` with it; no resident service, every ask runs the
// checker to completion.
// Single-flight per project (and per placement): a burst of asks pools into one run plus one trailing rerun for what
// queued.
// The checker runs in the spawned process, not this one's heap.

export type { CheckPlacement, RunEnv, RunLimits } from "./checker.js";
export type { Diagnostic, DiagReport, Unavailable } from "./report.js";

export interface DiagnoseOptions {
    readonly files: readonly string[];
    // Set when `files` name a tree view this process isn't standing in; the checker is entered into it.
    readonly placement?: CheckPlacement;
    // How long each run may take and what queue it starts behind; left out, 30 s, unqueued. A burst pooled into one run
    // takes the limits of the ask that started it.
    readonly limits?: RunLimits;
    // Laid over this process's environment for the checker (checker.ts RunEnv): the sandbox's turn-end check stamps the
    // conversation whose edit is checked. ONE RUN, ONE OWNER: a burst pooled into one run is charged to the ask that
    // started it, and the trailing rerun to the first ask that queued for it, never split, since a process has one
    // environment. Pooling is kept, rather than a run per asker, because one run is the memory peak.
    readonly env?: RunEnv;
}

interface QueuedAsk {
    readonly site: RunSite;
    readonly answer: PromiseWithResolvers<ProjectCheck>;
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

const runPooled = async (project: Project, key: string, site: RunSite): Promise<ProjectCheck> => {
    flights.set(key, undefined);
    try {
        return await checkProject(project, site);
    } finally {
        // Whatever became of this run: a project left marked in flight would answer no later ask.
        const queued = flights.get(key);
        if (queued === undefined) {
            flights.delete(key);
        } else {
            queued.answer.resolve(runPooled(project, key, queued.site));
        }
    }
};

const checkCoalesced = (project: Project, site: RunSite): Promise<ProjectCheck> => {
    const key = flightKey(project.tsconfig, site.placement);
    if (!flights.has(key)) {
        return runPooled(project, key, site);
    }
    // A run already going may have read the files before the edit this ask is about, so it waits for the next.
    let queued = flights.get(key);
    if (queued === undefined) {
        queued = { site, answer: Promise.withResolvers() };
        flights.set(key, queued);
    }
    return queued.answer.promise;
};

/** What one project's check says about the files asked of it. */
export type ProjectReport = { readonly project: Project; readonly asked: readonly string[] } & (
    | { readonly failure: string }
    | {
          // In the files asked about, and in the project's other files.
          readonly diagnostics: readonly Diagnostic[];
          readonly elsewhere: readonly Diagnostic[];
          // Asked files the project does not compile, so nothing here is a word on them.
          readonly notCompiled: readonly string[];
          readonly checked: number;
          readonly syntaxOnly: boolean;
          readonly ms: number;
      }
);

export interface ProjectAsk {
    readonly project: Project;
    readonly files: readonly string[];
}

/** The projects that answer for `files`, each with the files it answers for. */
export const asksOf = (files: readonly string[]): ProjectAsk[] => {
    const asks = new Map<string, { project: Project; files: string[] }>();
    for (const file of files) {
        for (const project of projectsOf(file)) {
            const ask = asks.get(project.tsconfig) ?? { project, files: [] };
            ask.files.push(resolve(file));
            asks.set(project.tsconfig, ask);
        }
    }
    return [...asks.values()];
};

export const reportOn = async ({ project, files }: ProjectAsk, site: RunSite): Promise<ProjectReport> => {
    const check = await checkCoalesced(project, site);
    if ("failure" in check) {
        return { project, asked: files, failure: check.failure };
    }
    const asked = new Set(files);
    return {
        project,
        asked: files,
        diagnostics: check.diagnostics.filter((d) => asked.has(d.file)),
        elsewhere: check.diagnostics.filter((d) => !asked.has(d.file)),
        notCompiled: files.filter((file) => !check.files.has(file)),
        checked: check.files.size,
        syntaxOnly: check.syntaxOnly,
        ms: check.ms,
    };
};

// Diagnostics for `files`, or undefined if none of them sit under a tsconfig project.
// A report distinguishes verdicts from refusals per file.
export const diagnose = async ({ files, ...site }: DiagnoseOptions): Promise<DiagReport | undefined> => {
    const asks = asksOf(files);
    if (asks.length === 0) {
        return undefined;
    }
    const reports = await Promise.all(asks.map((ask) => reportOn(ask, site)));
    const once = (found: readonly Diagnostic[]): Diagnostic[] => [...new Map(found.map((d) => [JSON.stringify(d), d])).values()];
    return {
        diagnostics: once(reports.flatMap((r) => ("failure" in r ? [] : r.diagnostics))),
        elsewhere: once(reports.flatMap((r) => ("failure" in r ? [] : r.elsewhere))),
        unavailable: reports.flatMap((r) => ("failure" in r ? r.asked.map((file) => ({ file, reason: r.failure })) : [])),
    };
};
