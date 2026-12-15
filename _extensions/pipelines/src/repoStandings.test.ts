import type { CiRepo, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n";
import { manifest } from "./manifest";
import { repoStandings, standingNote } from "./repoStandings";

// The note's words are the extension's own catalog, which the host mounts before anything reads it.
await registerExtensionMessages(extensionIdOf(manifest), messages);

/* The board's running order. */

const repo = (name: string, hookWarning?: string): CiRepo => ({
    repo: name,
    host: "github",
    project: `radarsu/${name}`,
    url: `https://github.com/radarsu/${name}`,
    ...(hookWarning === undefined ? {} : { hookWarning }),
});

const run = (at: string, status: PipelineRun["status"], createdAt: number, branch = "main"): PipelineRun => ({
    repo: at,
    host: "github",
    project: `radarsu/${at}`,
    runId: createdAt,
    branch,
    sha: "abc1234",
    status,
    url: "u",
    createdAt,
});

test("a branch gone quiet for a week no longer ranks its repository as failing", () => {
    const day = 24 * 60 * 60_000;
    const now = 30 * day;
    const runs = [run("registry", "success", now - day), run("registry", "failed", now - 8 * day, "listing/old-pr")];
    expect(repoStandings([repo("registry")], runs, now)[0]).toMatchObject({ failing: 0 });
    expect(repoStandings([repo("registry")], runs, now - 2 * day)[0]).toMatchObject({ failing: 1 });
    // No clock, no ageing: the reading the board had before.
    expect(repoStandings([repo("registry")], runs)[0]).toMatchObject({ failing: 1 });
});

test("a repository with a broken branch leads, whatever the discovery order was", () => {
    const standings = repoStandings(
        [repo("a-quiet"), repo("b-passing"), repo("c-broken")],
        [run("b-passing", "success", 90), run("c-broken", "failed", 10)],
    );
    expect(standings.map((standing) => standing.repo.repo)).toEqual(["c-broken", "b-passing", "a-quiet"]);
    // Broken wins on tier, not on recency: b-passing's run is the newer one by 80.
    expect(standings[0]).toMatchObject({ failing: 1, running: 0, silent: false });
});

test("running outranks passing, and passing outranks never-ran", () => {
    const standings = repoStandings([repo("passing"), repo("never"), repo("moving")], [run("passing", "success", 90), run("moving", "running", 10)]);
    expect(standings.map((standing) => standing.repo.repo)).toEqual(["moving", "passing", "never"]);
});

test("queued shares the in-flight tier but is counted, and said, apart from running", () => {
    const [waiting, passing] = repoStandings([repo("passing"), repo("waiting")], [run("passing", "success", 90), run("waiting", "queued", 10)]);
    // Unfinished business outranks a settled repository whether or not a runner has picked it up yet.
    expect(waiting?.repo.repo).toBe("waiting");
    expect(passing?.repo.repo).toBe("passing");
    expect(waiting).toMatchObject({ running: 0, queued: 1 });
    // The words are the point: "1 queued" sends a reader to look at their runners, "1 running" tells them to wait.
    expect(standingNote(waiting!)).toContain("1 queued");
    expect(standingNote(waiting!)).not.toContain("running");
});

test("a webhook warning outranks passing and keeps the repository off the silent list", () => {
    const [first, second] = repoStandings([repo("passing"), repo("warned", "Could not register the hook")], [run("passing", "success", 90)]);
    expect(first?.repo.repo).toBe("warned");
    // No runs at all, and still not silent: the warning is the explanation for the silence, so it earns a
    // section rather than being folded away into the rail.
    expect(first).toMatchObject({ runs: [], silent: false });
    expect(second?.repo.repo).toBe("passing");
});

test("inside a tier the newest run leads, and repositories with no runs fall back to their names", () => {
    const standings = repoStandings(
        [repo("z-silent"), repo("older"), repo("a-silent"), repo("newer")],
        [run("older", "success", 10), run("newer", "success", 90)],
    );
    expect(standings.map((standing) => standing.repo.repo)).toEqual(["newer", "older", "a-silent", "z-silent"]);
    expect(standings.filter((standing) => standing.silent).map((standing) => standing.repo.repo)).toEqual(["a-silent", "z-silent"]);
});

test("failing counts broken branches, not failed runs", () => {
    // One breakage three runs deep is one thing to fix: the same edge-not-level rule the rail badge runs on.
    const [only] = repoStandings([repo("one")], [run("one", "failed", 30), run("one", "failed", 20), run("one", "failed", 10)]);
    expect(only).toMatchObject({ failing: 1 });
    const [two] = repoStandings([repo("one")], [run("one", "failed", 30), run("one", "failed", 20, "feat")]);
    expect(two).toMatchObject({ failing: 2 });
});

test("the row's tooltip says the whole state the single number cannot", () => {
    const [broken] = repoStandings([repo("one")], [run("one", "failed", 30), run("one", "running", 20, "feat")]);
    const brokenNote = standingNote(broken!);
    expect(brokenNote).toContain(String(broken!.failing));
    expect(brokenNote).toContain(String(broken!.running));
    expect(brokenNote).toContain(String(broken!.runs.length));
    const [quiet] = repoStandings([repo("two", "no public URL")], []);
    const quietNote = standingNote(quiet!);
    expect(quiet!.runs).toHaveLength(0);
    expect(quiet!.repo.hookWarning).toBe("no public URL");
    expect(quietNote).toContain("webhook");
    expect(quietNote).not.toContain(String(broken!.failing));
    expect(brokenNote).not.toBe(quietNote);
});
