import type { Problem, ProblemPress } from "@intentic/extension-api";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { type FixJob, fleetReasons, startCiFix } from "./ci-fix.js";
import type { PipelinesDaemon } from "./daemon.js";
import type { Repair } from "./repair.js";

// The refusal names what the fleet did and in which jobs, not the repository steps the jobs happened to be in when it did.
test("a fleet failure is told by the sign its logs carry, with the jobs that carry it", () => {
    const docker = "##[error]Process completed with exit code 255.\nCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?";
    const failed = [
        { job: "verify-providers", id: 1, step: "Run bash _tools/scripts/ci/install-provider-clis.sh" },
        { job: "e2e-signin", id: 2, step: "Run pnpm --filter @intentic/e2e exec playwright install --with-deps chromium" },
        { job: "desktop-check", id: 3, step: "Run cargo test --manifest-path _editor/desktop-app/src-tauri/Cargo.toml" },
    ];
    expect(fleetReasons(failed, ["npm error network read ETIMEDOUT", docker, docker])).toEqual(["the runner's Docker daemon stopped answering (e2e-signin, desktop-check)"]);
    expect(fleetReasons([{ job: "test", id: 4, step: "Set up job" }], [""])).toEqual(["every failed job died in the runner's own steps (Set up job)"]);
    expect(fleetReasons([{ job: "test", id: 5, step: "Run pnpm test" }], ["FAIL src/api.test.ts"])).toEqual([]);
    // A runner that lost its connection says so only in the job's annotations, under a log that reads like any other.
    const lost = "The self-hosted runner: radarsu-worker-3 lost communication with the server.";
    expect(fleetReasons([{ job: "e2e", id: 6, annotations: [lost] }], ["FAIL src/api.test.ts"])).toEqual(["its runner lost its connection to the forge (e2e)"]);
});

// What a press hands the sandbox (`api.problems`): the failure as it stands now, in both the opening and the nudge, so an
// attempt that carries on hears what failed since. Which job it runs as is the request's, `pipeline-fix` unless it is for
// main's one fix agent.
test("a press hands the sandbox the failure as it stands now, under the run's own conversation, with whoever pressed and their pick", async () => {
    const asked: { readonly job: FixJob; readonly problem: Problem; readonly press: ProblemPress | undefined }[] = [];
    const deskOf = (job: FixJob): Repair["desks"][FixJob] => ({
        owedChanged: () => undefined,
        start: async (problem, press) => {
            asked.push({ job, problem, press });
            return { kind: "started", conversationId: problem.id, attempt: 1 };
        },
    });
    const repair = unstubbed<Repair>("repair", {
        daemon: unstubbed<PipelinesDaemon>("daemon", { roster: async () => [], archivedIds: async () => [] }),
        desks: { "pipeline-fix": deskOf("pipeline-fix"), "pipeline-repair": deskOf("pipeline-repair") },
    });
    const press = { mode: "continue" as const, pick: { agent: "claude", model: "test-model" }, sendAt: 1_900_000_000_000, sendAtReopen: true };
    const request = {
        project: { repo: "web", host: "github" as const, project: "acme/web", branches: ["main"], named: true, concluded: [] },
        runId: 7,
        run: unstubbed<PipelineRun>("run", { branch: "main", url: "https://github.com/acme/web/actions/runs/7", title: "Retry" }),
        evidence: { failedJobs: ["new failure"], failedJobIds: [71], logs: "Error: new failure from the latest snapshot", infra: false, infraReasons: [] },
    };
    expect(await startCiFix(repair, request, press)).toEqual({ kind: "started", conversationId: "fix-web-7", attempt: 1 });
    expect(asked).toMatchObject([{ job: "pipeline-fix", problem: { id: "fix-web-7", title: "Fix CI: Retry" }, press }]);
    const [{ problem } = { problem: undefined }] = asked;
    expect(problem?.outside).toBeUndefined();
    for (const words of [problem?.brief, problem?.nudge]) {
        expect(words).toContain("Error: new failure from the latest snapshot");
        expect(words).toContain("commit your fix and it goes through review");
    }
    expect(problem?.brief).toContain("failed on branch main (https://github.com/acme/web/actions/runs/7)");
    expect(problem?.nudge).toStartWith(`The CI failure on "web" on branch main (https://github.com/acme/web/actions/runs/7) is still open, and this conversation is the attempt at it.`);
    // A branch's agent that pushes its own fix is told so in both, an attempt from before the setting included.
    await startCiFix(repair, { ...request, pushBranch: { branch: "bump/kit", mainLines: true } });
    for (const words of [asked[1]?.problem.brief, asked[1]?.problem.nudge]) {
        expect(words).toContain("YOU PUSH YOUR FIX TO bump/kit YOURSELF");
        expect(words).not.toContain("goes through review");
    }
    await startCiFix(repair, { ...request, job: "pipeline-repair" });
    expect(asked[2]).toMatchObject({ job: "pipeline-repair", press: undefined });
});
