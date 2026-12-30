import { errorMessage } from "@intentic/base/errors";
import type { ActivityRow, Disposable, ExtensionServerApi, ProblemDesk } from "@intentic/extension-api";
import type { CiMainLine, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { FixJob } from "./ci-fix.js";
import type { PipelinesDaemon } from "./daemon.js";
import type { Logger, LogFields } from "./log.js";
import type { RepairStore } from "./repair-store.js";

/* WHAT MAIN'S FIX AGENT WORKS WITH (2026-11-26), in place of the daemon's services it had until it moved here: the daemon's
   doors (daemon.ts), the sandbox's agents on problems (`api.problems`), its own record (repair-store.ts), the log and the
   activity feed, the owner's switches, the runs the CI feed told of, work held while a run's failures wait to be handed
   over or promised for later, and where failed jobs' logs are kept. */

// A repository wired to CI, as the core names it with its main line (GET /ci/main-lines).
export type CiProject = CiMainLine;

export interface Repair {
    readonly daemon: PipelinesDaemon;
    // Where a failure gets its agent, by the job it runs as (ci-fix.ts); the fix job's is also where the sandbox hears
    // that the branches owed one moved.
    readonly desks: Readonly<Record<FixJob, Pick<ProblemDesk, "start" | "owedChanged">>>;
    readonly store: RepairStore;
    readonly logger: Logger;
    // A row in the sandbox's activity feed (`ci.repair_started`, …).
    readonly activity: (row: ActivityRow) => Promise<void>;
    // (2026-12-21) Whether the `pipeline-repair` job is on a rung of the model ladder now (repair-switch.ts): main's
    // repair starts by itself only while it is, and on none main's failure is only reported. Until then the extension's
    // own `autoRepair` setting. The branches' fix agent goes by its own job, which the sandbox asks (branch-fixer.ts).
    readonly repairOnLadder: () => Promise<boolean>;
    // The extension's own `pushFixes` setting: on, main's fix agent pushes its fixes to the main line itself; off, they
    // wait on its branch for the owner to land, commit and push. False in a hands-off sandbox, as `pushBranchFixes` is.
    readonly pushFixes: () => Promise<boolean>;
    // (2026-12-22) The extension's own `pushBranchFixes` setting: on, the fix agent on any other failing branch pushes its
    // fix to that branch itself (branch-fixer/branch-push.ts); off, it waits on its own branch for the owner to land.
    readonly pushBranchFixes: () => Promise<boolean>;
    // A run the CI feed told of, by its repository and id: what a job's own frame does not say of it (what set it off).
    readonly knownRun: (repo: string, runId: number) => PipelineRun | undefined;
    // Work in flight (`api.work.hold`): a run's failures parked for their handover keep the sandbox from an update.
    readonly hold: (label: string) => Disposable;
    // (2026-12-23) Work promised for a moment (`api.work.at`): what is tried again later (later.ts).
    readonly at: ExtensionServerApi["work"]["at"];
    // Where failed jobs' whole logs are kept for the fix agent to read (job-logs.ts).
    readonly logsRoot: string;
}

// Where a best-effort step failed, for its log line.
export type Where = LogFields;

// A best-effort step: what it answers, or, when it throws, the fallback, with the failure logged. Nothing the fixer does
// may fail the frame or the pass that brought it the news.
export const orElse = async <T>(repair: Pick<Repair, "logger">, work: Promise<T>, fallback: T, message: string, where: Where): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        repair.logger.warn({ ...where, err: errorMessage(error) }, message);
        return fallback;
    }
};

export const tell = (repair: Pick<Repair, "activity" | "logger">, type: string, content: string, outcome: "ok" | "error", conversationId?: string): void => {
    void orElse(repair, repair.activity({ type, content, outcome, conversationId }), undefined, "ci repair: activity append failed", { type });
};

// The repository a main line's news is about, as the core maps it now; undefined for one no longer wired to CI.
export const projectOf = async (repair: Pick<Repair, "daemon">, repo: string): Promise<CiProject | undefined> =>
    (await repair.daemon.mainLines()).find((line) => line.repo === repo);

// Whether a failure on this branch is main's: any other branch is somebody's work in progress.
export const isMainLine = (project: CiProject, branch: string): boolean => project.branches.includes(branch);
