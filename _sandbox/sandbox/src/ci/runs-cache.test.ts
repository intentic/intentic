import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { createRunsCache } from "./runs-cache.js";

const run = (runId: number, status: PipelineRun["status"]): PipelineRun => ({
    repo: "web",
    host: "github",
    project: "acme/web",
    runId,
    branch: "main",
    sha: "abc1234def",
    status,
    url: `https://github.com/acme/web/actions/runs/${runId}`,
    createdAt: runId * 1000,
});

afterEach(() => jest.useRealTimers());

// A forge may deliver a phase after the ending it preceded; the board must not show a finished run running again.
test("a delivery freshens its run in place, never takes back an ending, and never extends how long the sweep is served", () => {
    jest.useFakeTimers();
    const cache = createRunsCache(1000);
    const kept = () => cache.sweep()?.map((entry) => [entry.runId, entry.status]);
    expect(kept()).toBeUndefined();
    cache.replace([run(1, "queued"), run(2, "success")]);
    cache.upsert(run(1, "running"));
    expect(kept()).toEqual([
        [2, "success"],
        [1, "running"],
    ]);
    cache.upsert(run(1, "failed"));
    cache.upsert(run(1, "running"));
    cache.upsert(run(3, "queued"));
    expect(kept()).toEqual([
        [3, "queued"],
        [2, "success"],
        [1, "failed"],
    ]);
    jest.advanceTimersByTime(900);
    cache.upsert(run(4, "success"));
    jest.advanceTimersByTime(200);
    expect(kept()).toBeUndefined();
});

test("a picture past its time is still held for a board to be drawn from; one never swept is not", () => {
    jest.useFakeTimers();
    const cache = createRunsCache(1000);
    cache.upsert(run(1, "queued"));
    expect(cache.held()).toBeUndefined();
    cache.replace([run(1, "queued")]);
    jest.advanceTimersByTime(60_000);
    cache.upsert(run(1, "success"));
    expect(cache.sweep()).toBeUndefined();
    expect(cache.held()?.map((entry) => entry.status)).toEqual(["success"]);
});
