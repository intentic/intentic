import type { PipelineJob, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { branchKey } from "./ciStreaks";

// Whether the same job keeps failing across runs, not just whether a run failed; counted per repo+branch since the same
// job name on different branches is a different story.

export interface JobFailureRun {
    readonly repo: string;
    readonly branch: string;
    readonly createdAt: number;
    // Undefined until that run's jobs load; distinct from an empty array, which does break a streak.
    readonly failed: readonly string[] | undefined;
}

interface RecurringFailure {
    readonly job: string;
    readonly repo: string;
    readonly branch: string;
    // Consecutive most-recent runs on this branch in which the job failed.
    readonly runs: number;
}

// Two consecutive failures is the threshold for calling it a recurring pattern.
const RECURRING_MIN = 2;

const failedJobNames = (jobs: readonly PipelineJob[]): string[] => jobs.filter((job) => job.status === `failed`).map((job) => job.name);

// Failed-job names for a run: prefers fetched jobs, falling back to the daemon's summary (present on webhook-delivered
// runs, absent from REST backfill).
export const failedOf = (run: PipelineRun, jobs: readonly PipelineJob[] | undefined): readonly string[] | undefined =>
    jobs !== undefined ? failedJobNames(jobs) : run.failedJobs;

// Walks each branch newest-first, counting each job's uninterrupted failure streak; a run with unloaded jobs stops the
// walk instead of breaking the streak, since missing data is not evidence the job passed.
export const recurringFailures = (history: readonly JobFailureRun[]): RecurringFailure[] => {
    const recurring = [...Map.groupBy(history, branchKey).values()].flatMap((group): RecurringFailure[] => {
        const runs = group.toSorted((a, b) => b.createdAt - a.createdAt).map((run) => run.failed);
        const [newest] = group;
        return newest === undefined
            ? []
            : [...new Set(runs[0])].map((job) => {
                  const ended = runs.findIndex((failed) => failed?.includes(job) !== true);
                  return { job, repo: newest.repo, branch: newest.branch, runs: ended === -1 ? runs.length : ended };
              });
    });
    // Worst offender first.
    return recurring.filter((item) => item.runs >= RECURRING_MIN).toSorted((a, b) => b.runs - a.runs || a.job.localeCompare(b.job));
};
