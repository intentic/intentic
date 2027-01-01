import { CiFixParamSchema, type CiRunsResponse } from "@intentic/sandbox-contract/schemas/ci";
import { z } from "zod";

// The routes this extension's backend answers (src/server/board.ts), named once for both halves. Each answer is a shape of
// the wire contract's `schemas/ci`, which only grows, so a newer browser half reads an older backend's answer and the
// other way round. Until 2026-11-26 the daemon answered each of these itself (`GET /ci/runs` with main's failures,
// `POST /ci/runs/jobs` with the graph drawn, `POST /ci/failures/forget`, `POST /ci/fix`), which a daemon older
// than this backend still does (backendRead.ts).

// GET runs: what the forges report, with main's failures and the steps fix agents ended on (`BoardRuns`).
export const RUNS_ROUTE = `runs`;
// POST jobs { repo, runId }: one run's jobs with their graph drawn from its workflow file (`CiJobsResponse`).
export const JOBS_ROUTE = `jobs`;
// POST forget { repo, branch, workflow? }: a workflow, or the whole failure, taken off a failing main line (`{ ok }`).
export const FORGET_ROUTE = `forget`;
// POST fix (`FixParam`): an agent put on a failed run, as whoever pressed (`CiFixResponse`).
export const FIX_ROUTE = `fix`;
// (2027-01-01) Beside the contract's own fields, `step`: a maintainer's yes to the step outside the repository that the run's
// fix agent left them, in the words they read. The agent the press starts takes it.
export const FixParamSchema = CiFixParamSchema.extend({ step: z.string().optional() });
export type FixParam = z.infer<typeof FixParamSchema>;
// POST verdict { repo, runId }: whether a failed run is the code's to fix, read as a Fix press would read it, before anyone
// presses (`CiVerdictResponse`). No daemon from before the backend answers it, and none is needed: unanswered, the row
// offers Fix as it always did and the press says the refusal itself.
export const VERDICT_ROUTE = `verdict`;
// POST run { repo, runId }: one run as its forge says it is now (`{ run }`), for a run the list no longer holds: the daemon
// keeps each repository's newest few, and a release that takes hours has left them before it ends. No daemon from before
// the backend answers it.
export const RUN_ROUTE = `run`;

/** Why a failed run is no code failure (a runner that died, a cancel no step of its own caused), each reason in words; empty
 *  when the code is what failed, which is the one case an agent on it can fix. */
export interface CiVerdictResponse {
    readonly notCode: readonly string[];
}

/** (2026-12-22) A main-line run the CI runners failed rather than the code, and when its failed jobs are re-run by
 *  themselves; without `retryAt` nothing re-runs it any more. In the runs answer beside the contract's own fields. */
export interface RunnerFailure {
    readonly repo: string;
    readonly runId: number;
    // What the runners did, as the forge says it.
    readonly says: string;
    readonly retryAt?: number | undefined;
}

/** (2027-01-01) A failed release's run that an earlier release's fix agent speaks for: its fix is still going, or this release
 *  failed on what that one did and its step still stands. The run has no agent of its own. */
export interface ReleaseAgent {
    readonly repo: string;
    readonly runId: number;
    readonly conversationId: string;
}

export type BoardRuns = CiRunsResponse & {
    readonly runnerFailures?: readonly RunnerFailure[] | undefined;
    readonly releaseAgents?: readonly ReleaseAgent[] | undefined;
};

// What a daemon from before the backend answers the same at, for the way back (backendCall.ts): the two it took off its
// contract. The runs and a run's jobs are still the contract's, reached through its typed client.
export const LEGACY = {
    forget: `/ci/failures/forget`,
    fix: `/ci/fix`,
} as const;
