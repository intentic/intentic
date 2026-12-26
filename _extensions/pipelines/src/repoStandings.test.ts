import type { CiRepo, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { repoStandings } from "./repoStandings";
import { pipelineRun } from "./testing";

const repo = (name: string, hookWarning?: string): CiRepo => ({
    repo: name,
    host: "github",
    project: `acme/${name}`,
    url: `https://github.com/acme/${name}`,
    hookWarning,
});
const run = (at: string, status: PipelineRun["status"], createdAt: number, branch = "main"): PipelineRun =>
    pipelineRun({ runId: createdAt, repo: at, status, createdAt, branch });

it("orders repositories by how loudly each asks, then by newest run, then by name", () => {
    const standings = repoStandings(
        [repo("z-silent"), repo("a-silent"), repo("warned", "no hook"), repo("older"), repo("newer"), repo("queued"), repo("broken")],
        [run("older", "success", 80), run("newer", "success", 90), run("queued", "queued", 20), run("broken", "failed", 10)],
    );
    expect(standings.map((standing) => standing.repo.repo)).toEqual(["broken", "queued", "warned", "newer", "older", "a-silent", "z-silent"]);
    // A warning explains the silence, so its repository keeps a section.
    expect(standings.filter((standing) => standing.silent).map((standing) => standing.repo.repo)).toEqual(["a-silent", "z-silent"]);
});

it("counts failing branches rather than failed runs, and drops one nothing has run on for a week", () => {
    const day = 24 * 60 * 60_000;
    const now = 30 * day;
    const runs = [run("one", "failed", now - 1), run("one", "failed", now - 2), run("one", "failed", now - 8 * day, "listing/old-pr")];
    expect(repoStandings([repo("one")], runs, now)[0]).toMatchObject({ failing: 1 });
    expect(repoStandings([repo("one")], runs, now - 2 * day)[0]).toMatchObject({ failing: 2 });
});
