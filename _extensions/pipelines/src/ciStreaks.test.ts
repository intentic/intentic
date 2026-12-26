import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { arrivesOpen, failureStreaks, openFailures, releaseFailures, supersededBy } from "./ciStreaks";
import { recurringFailures } from "./failureHistory";
import { pipelineRun } from "./testing";

// Whether a branch is failing right now, read off its last commit rather than its last run. The same sha on several runs
// is one push firing several workflows.
const run = (runId: number, status: PipelineRun["status"], createdAt: number, branch = "main", sha = `sha${runId}`): PipelineRun =>
    pipelineRun({ runId, status, createdAt, branch, sha });

const badge = (runs: readonly PipelineRun[]) => failureStreaks(runs).map(({ branch, since }) => `${branch} since ${since}`);
// Each closed failure with the run that closed it.
const closed = (runs: readonly PipelineRun[]) => [...supersededBy(runs)].map(([failure, by]) => `${failure.runId}<${by.runId}`);

it.each<[string, PipelineRun[], string[]]>([
    [
        "starts when the branch started failing",
        [run(1, "failed", 50), run(2, "failed", 40), run(3, "failed", 30), run(4, "success", 20)],
        ["main since 30"],
    ],
    ["ends at a commit that passes", [run(1, "success", 50), run(2, "failed", 40)], []],
    // Whichever sibling the forge timestamps last.
    [
        "counts a commit with one failed workflow among passing ones",
        [run(1, "failed", 49, "main", "head"), run(2, "success", 50, "main", "head")],
        ["main since 49"],
    ],
    [
        "takes no verdict from a cancelled, skipped or running run",
        [run(1, "running", 60), run(2, "canceled", 55), run(3, "failed", 50), run(4, "skipped", 45), run(5, "failed", 40), run(6, "success", 30)],
        ["main since 40"],
    ],
    [
        "is per branch, the newest breakage first",
        [run(1, "failed", 50), run(2, "failed", 60, "feat"), run(3, "success", 30, "feat")],
        ["feat since 60", "main since 50"],
    ],
    // A tag never gets another commit: the rail said "1" over release v1.413.0 for hours (2026-11-12).
    [
        "leaves a release tag out",
        [run(1, "failed", 50, "v1.413.0"), run(2, "failed", 40, "v2.0.0-beta.1"), run(3, "failed", 30, "release-v1")],
        ["release-v1 since 30"],
    ],
])("a streak %s", (_, runs, expected) => {
    expect(badge(runs)).toEqual(expected);
});

it("closes a failure with the first later commit that passed whole, never with a pass on its own commit", () => {
    const failure = run(1, "failed", 10, "main", "broken");
    const sibling = run(2, "success", 11, "main", "broken");
    expect(closed([sibling, failure, run(3, "success", 60, "feat"), run(4, "canceled", 61)])).toEqual([]);
    expect(closed([run(6, "success", 30), run(5, "success", 20), sibling, failure])).toEqual(["1<5"]);
    // A quick workflow's pass is not the commit's while its CI still runs; a failure on it already is.
    const quick = run(7, "success", 31, "main", "next");
    expect(closed([quick, run(8, "running", 30, "main", "next"), failure])).toEqual([]);
    expect(badge([quick, run(8, "running", 30, "main", "next"), failure])).toEqual(["main since 10"]);
    expect(closed([quick, run(8, "success", 30, "main", "next"), failure])).toEqual(["1<7"]);
});

it("reads a release's failure per workflow: open until a later release of that workflow finishes", () => {
    const release = (runId: number, status: PipelineRun["status"], workflow = "webstore publish") => ({
        ...run(runId, status, runId * 10, `v1.${runId}.0`),
        workflow,
    });
    const failed = release(1, "failed");
    const other = release(2, "success", "msstore publish");
    const again = release(3, "failed");
    expect([...releaseFailures([failed, other])]).toEqual([failed]);
    expect([...releaseFailures([failed, other, again])]).toEqual([again]);
    expect(releaseFailures([failed, other, release(4, "success")]).size).toBe(0);
    expect(closed([failed, other, release(4, "success")])).toEqual(["1<4"]);
});

it("opens a branch's newest commit: its failures and its unfinished runs, never a tag's or an older commit's", () => {
    const broke = run(1, "failed", 50, "main", "head");
    const second = run(2, "failed", 49, "main", "head");
    const queued = run(3, "queued", 48, "main", "head");
    const behind = run(4, "failed", 40);
    const stale = run(5, "running", 39, "main", "before");
    const tag = [run(6, "running", 70, "v1.245.0"), run(7, "failed", 69, "v1.244.0")];
    expect([...openFailures([broke, second, queued, behind])]).toEqual([broke, second]);
    expect(arrivesOpen([broke, second, queued, behind, stale, ...tag])).toEqual(new Set([queued, broke, second]));
    // A push whose runs are all still going, beside the failure the last commit left open.
    const pushed = run(8, "running", 60);
    expect(arrivesOpen([pushed, broke])).toEqual(new Set([pushed, broke]));
    expect(arrivesOpen([run(9, "success", 60), broke]).size).toBe(0);
});

it("counts the runs in a row a job failed, per branch, stopping at a pass and at a run whose jobs are not read", () => {
    const entry = (createdAt: number, failed: readonly string[] | undefined, branch = "main") => ({ repo: "web", branch, createdAt, failed });
    const words = (history: Parameters<typeof recurringFailures>[0]) =>
        recurringFailures(history).map((item) => `${item.branch} ${item.job} ×${item.runs}`);
    expect(
        words([entry(30, ["eslint"]), entry(50, ["eslint", "unit"]), entry(40, ["eslint"]), entry(45, ["eslint"], "feat"), entry(20, [])]),
    ).toEqual(["main eslint ×3"]);
    expect(words([entry(50, ["eslint"]), entry(40, []), entry(30, ["eslint"])])).toEqual([]);
    expect(words([entry(50, ["eslint"]), entry(40, ["eslint"]), entry(30, undefined), entry(20, ["eslint"])])).toEqual(["main eslint ×2"]);
});
