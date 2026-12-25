import type { GitRunner } from "@intentic/base/git";
import type { IndexRun, IndexRunHold } from "@intentic/sandbox-contract/schemas/git/index-run";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { createIndexRuns, IndexRunBusy, type IndexRunDeps, type IndexRunSteps } from "./index-run.js";

// The run registry's lifecycle over fake steps: what it publishes while going, how it settles, who joins whom, and that a
// cancel reaches the git it is waiting on. Real git is index.routes.integration.test.ts's.

// The registry with every step call in order, `staging` holding a stage and `lock` the repo lock until the test lets go.
const harness = (steps: Partial<IndexRunSteps> = {}, over: Partial<IndexRunDeps> = {}) => {
    const calls: string[] = [];
    const deps: IndexRunDeps = {
        logger: unstubbed<Services["logger"]>("logger", { info: () => {} }),
        perf: unstubbed<Services["perf"]>("perf", { track: (_op, _fields, run) => run() }),
        onRepo: async (repo, task) => {
            calls.push("lock");
            return task(`/work/${repo}`).finally(() => calls.push("unlock"));
        },
        whileCommitting: (_repo, run) => run(),
        invalidate: () => void calls.push("invalidate"),
        followCommit: async (repo, member) => void calls.push(`follow ${repo} ${String(member)} ${runs.state(repo).status}`),
        steps: {
            count: async () => ["a.ts", "b.ts"],
            hold: async () => undefined,
            stage: async () => void calls.push("stage"),
            commit: async () => {
                calls.push("commit");
                return true;
            },
            answer: async (_repo, _dir, committed) => ({ committed }),
            ...steps,
        },
        ...over,
    };
    const runs = createIndexRuns(deps);
    const settled = (repo = "app"): Promise<IndexRun> =>
        waitFor(() => {
            const run = runs.state(repo);
            expect(run.status).not.toBe("running");
            return run;
        });
    return { runs, calls, settled };
};
const COMMIT_ALL = { op: "commit", target: {}, message: "feat: all of it" } as const;
const STAGE_ALL = { op: "stage", target: {} } as const;

test("a run answers at once and walks its phases under the lock; a recorded commit is followed past the lock, before it settles", async () => {
    const { promise: staging, resolve: staged } = Promise.withResolvers<void>();
    const { runs, calls, settled } = harness({ stage: () => staging });
    const started = runs.start("app", { ...COMMIT_ALL, member: "m1" });
    expect(started).toMatchObject({ status: "running", op: "commit", phase: "waiting", command: "git commit" });
    expect(runs.state("app").id).toBe(started.id);
    await waitFor(() => expect(runs.state("app")).toMatchObject({ phase: "staging", files: { total: 2, done: 0 } }));
    staged();
    const verdict = await settled();
    expect(verdict).toMatchObject({ status: "passed", id: started.id, files: { total: 2, done: 2 }, result: { committed: true } });
    expect(verdict.phase).toBeUndefined();
    // The scan is dropped each time the index moved.
    expect(calls).toEqual(["lock", "invalidate", "commit", "invalidate", "unlock", "follow app m1 running"]);
});

test("a commit with no target stages nothing, one that records nothing is not followed, and a stage never commits", async () => {
    const { runs, calls, settled } = harness({ commit: async () => false });
    runs.start("app", { op: "commit", message: "fix: staged only" });
    expect(await settled()).toMatchObject({ status: "passed", result: { committed: false } });
    runs.start("lib", STAGE_ALL);
    expect(await settled("lib")).toMatchObject({ status: "passed", command: "git add" });
    expect(calls).toEqual(["lock", "invalidate", "unlock", "lock", "stage", "invalidate", "unlock"]);
});

test("the same request again while one runs joins it; a different one is refused, and another repository has its own", async () => {
    const { promise: staging, resolve: staged } = Promise.withResolvers<void>();
    const { runs, settled } = harness({ stage: () => staging });
    const first = runs.start("app", STAGE_ALL);
    expect(runs.start("app", STAGE_ALL).id).toBe(first.id);
    expect(() => runs.start("app", COMMIT_ALL)).toThrow(IndexRunBusy);
    expect(runs.start("lib", STAGE_ALL).id).not.toBe(first.id);
    staged();
    await settled();
    expect(runs.start("app", STAGE_ALL).id).not.toBe(first.id);
});

test("cancelling kills the git the run is waiting on, and the run settles as cancelled", async () => {
    // Never answers until its signal aborts, then rejects as killed git does: the cancel's only way out.
    const gitFor = (signal: AbortSignal): GitRunner => () => new Promise((_resolve, reject) => void signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const { runs, calls, settled } = harness({ stage: async (_repo, dir, _target, git) => void (await git(dir, ["add", "-A"])) }, { gitFor });
    runs.start("app", COMMIT_ALL);
    await waitFor(() => expect(runs.state("app").phase).toBe("staging"));
    runs.cancel("app");
    expect((await settled()).status).toBe("cancelled");
    expect(calls).not.toContain("commit");
});

test("a run cancelled while queued behind the lock settles at once, and neither runs nor overwrites the next once the lock frees", async () => {
    const { promise: lock, resolve: free } = Promise.withResolvers<void>();
    const { runs, calls, settled } = harness({}, { onRepo: async (repo, task) => lock.then(() => task(`/work/${repo}`)) });
    const queued = runs.start("app", STAGE_ALL);
    runs.cancel("app");
    expect(runs.state("app")).toMatchObject({ status: "cancelled", id: queued.id });
    const next = runs.start("app", { op: "stage", target: { paths: ["a.ts"] } });
    free();
    expect(await settled()).toMatchObject({ status: "passed", id: next.id });
    expect(calls).toEqual(["stage", "invalidate"]);
});

test("a stage over the guardrail stops before staging and holds what it found, unless confirmed", async () => {
    const held: IndexRunHold = { files: 53_000, dirs: [{ dir: "venv", files: 52_900 }] };
    const { runs, calls, settled } = harness({ hold: async () => held });
    runs.start("app", COMMIT_ALL);
    expect(await settled()).toMatchObject({ status: "error", held, reason: expect.stringContaining("53000") });
    expect(calls).toEqual(["lock", "unlock"]);
    runs.start("app", { ...COMMIT_ALL, confirmed: true });
    expect((await settled()).status).toBe("passed");
    expect(calls).toContain("commit");
});

test("git's refusal settles the run as failed with git's words, and the scan is dropped all the same", async () => {
    const refusal = Object.assign(new Error("Command failed"), { stderr: "fatal: pre-commit hook refused\n" });
    const { runs, calls, settled } = harness({ commit: () => Promise.reject(refusal) });
    runs.start("app", { op: "commit", message: "feat: nope" });
    expect(await settled()).toMatchObject({ status: "failed", reason: expect.stringContaining("pre-commit hook refused") });
    expect(calls).toEqual(["lock", "unlock", "invalidate"]);
});
