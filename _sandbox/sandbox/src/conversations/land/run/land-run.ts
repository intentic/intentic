import { mapPool } from "@intentic/base/async";
import type { GitRunner } from "@intentic/base/git";
import type { AgentSpan, LandMode } from "@intentic/sandbox-contract/schemas/agents";
import type { PerfTracker } from "../../../system/resources/perf.js";
import type { IsolatedAgent, RepoRecord } from "../../registry/agents-store.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { type BranchLines, lineDirOf } from "../branch/branch-land.js";

// A land's steps, timed: the phase is the perf op, and each step has its own rollup within it, across conversations and
// repositories (perf-rollup.ts spanSubject).
export const landTimings = (perf: Pick<PerfTracker, "track"> | undefined, id: string) =>
    <T>(phase: "prepare" | "plan" | "write" | "finish", step: string, run: () => Promise<T>, repo?: string): Promise<T> =>
        perf === undefined ? run() : perf.track(`agent.land.${phase}`, { id, step, repo }, run);
type LandTimings = ReturnType<typeof landTimings>;

// Everything one land holds constant across its repos; phase one reads it, phase two only the patch dir and runner.
export interface LandRun {
    readonly time: LandTimings;
    readonly worktrees: AgentWorktrees;
    readonly entry: IsolatedAgent;
    // The parent whose checkout takes the work instead of the main tree (land-target.ts).
    readonly into: string | undefined;
    readonly mode: LandMode;
    readonly span: AgentSpan;
    readonly lines: BranchLines;
    readonly patchDir: string;
    readonly git: GitRunner;
}

// The tree a repo's patch is written into: where its main line is read, unless a child lands into its parent's checkout.
export const writtenInto = (run: LandRun, repo: string): string =>
    run.into === undefined ? lineDirOf(run.worktrees, run.lines, repo) : run.worktrees.worktreeDir(run.into, repo);

// `task` over the composition, `limit` repos at once. One that throws fails the pass, once the repos under way beside it
// are done with their checkouts, and no further one is started.
export const overRepos = async (run: LandRun, limit: number, task: (composed: RepoRecord) => Promise<void>): Promise<void> => {
    const failures: unknown[] = [];
    await mapPool(run.entry.placement.repos, limit, async (composed) => {
        if (failures.length > 0) {
            return;
        }
        try {
            await task(composed);
        } catch (error) {
            failures.push(error);
        }
    });
    if (failures.length > 0) {
        throw failures[0];
    }
};
