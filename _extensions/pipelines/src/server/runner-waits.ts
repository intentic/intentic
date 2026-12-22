import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { RunnerFailure } from "../backendRoutes.js";
import { workflowOf } from "./main-streak.js";
import type { RunnerWait } from "./repair-store.js";
import { orElse, type Repair, tell } from "./repair.js";

/* MAIN'S RUNS THE CI RUNNERS FAILED, UNTIL A RUNNER TAKES THEM (2026-12-22). main-fleet.ts re-runs such a run once, at once,
   and that was all: with no macOS runner free at the forge the re-run died of the same thing fifteen minutes later, and
   main's Mobile workflow sat in the Inbox at "failed, nobody is on it" with a Fix button for an agent that would have been
   refused. Now a run failed by the runners again is re-run after a wait, longer each time, and only then is the owner's.
   It comes off once it passes, fails on its code, or a newer run of its workflow says how the branch is. */

// How long before each later re-run: a hosted runner is short for an hour or so, a machine of the owner's down for a night.
const RERUN_AFTER_MS = [30, 60, 120, 240].map((minutes) => minutes * 60_000);

// Each waiting run's clock; when it is due is on file, so a restart arms it again (resumeRunnerWaits).
const clocks = new Map<string, ReturnType<typeof setTimeout>>();

const keyOf = ({ repo, runId }: Pick<RunnerWait, "repo" | "runId">): string => `${repo}\n${runId}`;

const disarm = (wait: Pick<RunnerWait, "repo" | "runId">): void => {
    clearTimeout(clocks.get(keyOf(wait)));
    clocks.delete(keyOf(wait));
};

const arm = (repair: Repair, wait: RunnerWait, at: number): void => {
    disarm(wait);
    const { repo, runId } = wait;
    const clock = setTimeout(
        () => {
            clocks.delete(keyOf(wait));
            void orElse(repair, rerunDue(repair, repo, runId), undefined, "ci repair: a run the runners failed could not be re-run later", { repo, runId });
        },
        Math.max(0, at - Date.now()),
    );
    // The clock must not keep a stopping backend alive; the time is on file for the next activation.
    clock.unref?.();
    clocks.set(keyOf(wait), clock);
};

const forget = async (repair: Repair, wait: RunnerWait): Promise<void> => {
    disarm(wait);
    await repair.store.runnerWait(wait.repo, wait.runId, () => undefined);
};

const waitOf = async (repair: Pick<Repair, "store">, repo: string, runId: number): Promise<RunnerWait | undefined> =>
    (await repair.store.runnerWaits()).find((wait) => wait.repo === repo && wait.runId === runId);

// A run of the same workflow on the same branch, whichever one it is.
const sameLine = (wait: RunnerWait, run: Pick<PipelineRun, "repo" | "branch" | "workflow">): boolean =>
    wait.repo === run.repo && wait.branch === run.branch && wait.workflow === workflowOf(run.workflow);

// The wait is over: its failed jobs go again, unless a newer run of the workflow measures the branch by now.
const rerunDue = async (repair: Repair, repo: string, runId: number): Promise<void> => {
    const wait = await waitOf(repair, repo, runId);
    if (wait?.retryAt === undefined) {
        return;
    }
    const { runs } = await repair.daemon.runs();
    if (runs.some((run) => sameLine(wait, run) && run.runId > runId)) {
        await forget(repair, wait);
        return;
    }
    await repair.store.runnerWait(repo, runId, (current) => current && { ...current, retryAt: undefined });
    try {
        await repair.daemon.rerunFailed(repo, runId);
        repair.logger.info({ repo, runId, tries: wait.tries }, "ci repair: a run the runners failed was re-run after a wait");
    } catch (error) {
        await leaveToOwner(repair, wait);
        throw error;
    }
};

/** The runners failed the run and nothing here re-runs it any more: the board says whose move it is. */
export const leaveToOwner = async (repair: Repair, wait: Pick<RunnerWait, "repo" | "branch" | "workflow" | "runId" | "says">): Promise<void> => {
    disarm(wait);
    await repair.store.runnerWait(wait.repo, wait.runId, (current) => ({ tries: 0, ...current, ...wait, at: Date.now(), retryAt: undefined, left: true }));
};

/** The runners failed a run again after its first re-run: booked for another after a wait, or, those spent, the owner's.
 *  News of a failure already booked or left (a replay after a restart) changes nothing and is not said again. */
export const runnersFailedAgain = async (repair: Repair, run: PipelineRun, says: string, words: string): Promise<void> => {
    const known = await waitOf(repair, run.repo, run.runId);
    if (known?.retryAt !== undefined || known?.left === true) {
        return;
    }
    const wait = { repo: run.repo, branch: run.branch, workflow: workflowOf(run.workflow), runId: run.runId, says };
    const tries = known?.tries ?? 0;
    const after = RERUN_AFTER_MS[tries];
    const failed = `Run ${run.runId} of ${run.repo} failed on the CI fleet again after a re-run, so nobody was sent: ${words}.`;
    if (after === undefined) {
        await leaveToOwner(repair, wait);
        tell(repair, "ci.fleet_failed", `${failed} The runners need a look, not the code.`, "error");
        return;
    }
    const booked: RunnerWait = { ...wait, tries: tries + 1, at: Date.now(), retryAt: Date.now() + after };
    await repair.store.runnerWait(run.repo, run.runId, () => booked);
    arm(repair, booked, Date.now() + after);
    tell(repair, "ci.fleet_failed", `${failed} Its failed jobs are re-run in ${after / 60_000} min.`, "error");
};

/** A run of a main line moved: one going again needs no clock; a pass, or a newer run finished, ends the waits it answers. */
export const runnerWaitsHeard = async (repair: Repair, run: PipelineRun): Promise<void> => {
    const going = run.status === "queued" || run.status === "running";
    for (const wait of (await repair.store.runnerWaits()).filter((each) => sameLine(each, run))) {
        if (going && wait.runId === run.runId) {
            disarm(wait);
            await repair.store.runnerWait(wait.repo, wait.runId, (current) => current && { ...current, retryAt: undefined, left: undefined });
        } else if (!going && (wait.runId < run.runId || (wait.runId === run.runId && run.status === "success"))) {
            await forget(repair, wait);
        }
    }
};

/** The run failed on its code after all: main's fix agent has it. */
export const codeFailed = async (repair: Repair, run: Pick<PipelineRun, "repo" | "runId">): Promise<void> => {
    const wait = await waitOf(repair, run.repo, run.runId);
    if (wait !== undefined) {
        await forget(repair, wait);
    }
};

/** At activation: each re-run on file armed again for when it is due. */
export const resumeRunnerWaits = async (repair: Repair): Promise<void> => {
    for (const wait of await repair.store.runnerWaits()) {
        if (wait.retryAt !== undefined) {
            arm(repair, wait, wait.retryAt);
        }
    }
};

/** Main's runs the runners failed, as the board's runs read serves them. */
export const runnerFailures = async (repair: Pick<Repair, "store">): Promise<RunnerFailure[]> =>
    (await repair.store.runnerWaits()).map(({ repo, runId, says, retryAt }) => ({ repo, runId, says, retryAt }));

/** Test seam, and the deactivation's: forget what only this process holds, as a restart does. */
export const resetRunnerWaits = (): void => {
    for (const clock of clocks.values()) {
        clearTimeout(clock);
    }
    clocks.clear();
};
