import { forgeClientFor } from "./client.js";
import { GITHUB, GITLAB, scriptedForge } from "./forge.testing.js";
import type { FetchFn } from "./http.js";
import { type GithubRun, githubRun, githubStatus, gitlabHookRun, gitlabRun, gitlabStatus } from "./runs.js";

const run = (over: Partial<GithubRun> = {}): GithubRun => ({
    id: 5,
    head_branch: "main",
    head_sha: "abc1234def",
    status: "completed",
    conclusion: "failure",
    html_url: "u",
    created_at: "2026-07-29T10:00:00Z",
    updated_at: "2026-07-29T10:02:00Z",
    ...over,
});

test("a status neither forge documents reads as still running, waiting for a runner as queued, and any ending that did not pass as failed", () => {
    expect(["queued", "waiting", "some_new_phase"].map((status) => githubStatus(status, null))).toEqual(["queued", "queued", "running"]);
    expect(["success", "cancelled", "neutral", "timed_out", "startup_failure"].map((conclusion) => githubStatus("completed", conclusion))).toEqual([
        "success",
        "canceled",
        "skipped",
        "failed",
        "failed",
    ]);
    expect(["manual", "some_new_phase", "canceled", "failed"].map(gitlabStatus)).toEqual(["queued", "running", "canceled", "failed"]);
});

// What an agent on a failed run may flag: whoever set it off, unless only somebody who writes here could have. A fork's
// pull request runs a stranger's commit, which nothing starts an agent on unasked (the pipelines extension).
test("a run came in as its actor, trusted for what only a writer sets off on the repository's own code, and as whose fork it is", () => {
    const of = (over: Partial<GithubRun>) => {
        const { fork, parameters = [] } = githubRun(GITHUB, run({ actor: { login: "mallory", id: 66 }, ...over }));
        return { fork, from: parameters.map(({ name, value, trusted }) => `${name}=${value}${trusted === undefined ? "" : " trusted"}`) };
    };
    const own = { full_name: "Acme/Web", owner: { login: "o", id: 1 } };
    const repository = "github.repository=acme/web";
    expect(of({ event: "push", head_repository: own })).toEqual({ fork: undefined, from: ["github.account=66 trusted", repository] });
    expect(of({ event: "pull_request", head_repository: { full_name: "mallory/app", owner: { login: "mallory", id: 66 } } })).toEqual({
        fork: true,
        from: ["github.account=66", "github.fork-owner=66", repository],
    });
    // A fork deleted since is still a fork's commit; anybody's comment sets a workflow off on the repository's own code.
    expect(of({ event: "pull_request", head_repository: null })).toEqual({ fork: true, from: ["github.account=66", repository] });
    expect(of({ event: "issue_comment", head_repository: own })).toEqual({ fork: undefined, from: ["github.account=66", repository] });
});

test("a run takes as long as it ran, and one still queued or running nothing, however old", () => {
    expect(githubRun(GITHUB, run({ run_started_at: "2026-07-29T10:00:10Z" })).durationSeconds).toBe(110);
    expect(githubRun(GITHUB, run({ status: "queued", conclusion: null })).durationSeconds).toBeUndefined();
    const listed = { id: 42, name: null, ref: "main", sha: "abc", status: "success", web_url: "u", created_at: "2026-07-29T10:00:00Z", updated_at: "2026-07-29T10:03:00Z" };
    expect(gitlabRun(GITLAB, listed)).toMatchObject({ runId: 42, status: "success", durationSeconds: 180 });
    const hook = { object_attributes: { ...listed, duration: 95 }, project: { path_with_namespace: "group/app", web_url: "https://gitlab.example.com/group/app" }, commit: { title: "break the build" } };
    expect(gitlabHookRun(GITLAB, hook)).toMatchObject({ title: "break the build", durationSeconds: 95, url: "https://gitlab.example.com/group/app/-/pipelines/42" });
});

// Answers what `lists` holds by path, naming each answer by what it says and a 304 to whoever names it back.
const naming = (lists: Record<string, unknown>) => {
    const statuses: number[] = [];
    const fetchFn: FetchFn = async (input, init) => {
        const body = JSON.stringify(Object.entries(lists).find(([path]) => String(input).includes(path))?.[1]);
        const etag = `W/"${Bun.hash(body)}"`;
        const same = new Headers(init?.headers).get("if-none-match") === etag;
        statuses.push(same ? 304 : 200);
        return new Response(same ? null : body, { status: same ? 304 : 200, headers: { etag } });
    };
    return { fetchFn, answered: () => statuses.splice(0) };
};

// The board and the poller list a repository's runs about every minute, and nearly always get the list they had.
test("github's runs are listed again only when they moved, whoever asks, and never across tokens", async () => {
    const lists = { "/runs?": { workflow_runs: [run({ id: 1 })] } };
    const { fetchFn, answered } = naming(lists);
    const listed = async (project = GITHUB) => (await forgeClientFor("github", fetchFn).listRuns(project, 15)).map((each) => [each.repo, each.runId]);
    expect([await listed(), await listed(), answered()]).toEqual([[["web", 1]], [["web", 1]], [200, 304]]);
    lists["/runs?"].workflow_runs = [run({ id: 2 }), run({ id: 1 })];
    expect([(await listed()).length, answered()]).toEqual([2, [200]]);
    // Another account's token reads for itself, and so does the same repository mapped under another name.
    await listed({ ...GITHUB, account: { ...GITHUB.account, token: "another" } });
    expect(await listed({ ...GITHUB, repo: "renamed" })).toEqual([
        ["renamed", 2],
        ["renamed", 1],
    ]);
    expect(answered()).toEqual([200, 200]);
});

const PIPELINES = [
    { id: 42, ref: "main", sha: "sha-a", status: "success", web_url: "u42", created_at: "2026-07-29T10:00:00Z" },
    { id: 43, ref: "main", sha: "sha-b", status: "failed", web_url: "u43", created_at: "2026-07-29T11:00:00Z" },
];

test("gitlab's runs are named from the jobs feed, else the commits, and each list is downloaded only when it moved", async () => {
    const job = { commit: { title: "feat: the graph" }, user: { name: "Ada", avatar_url: "ada.png" }, pipeline: { id: 42, source: "push" } };
    const lists: Record<string, unknown> = {
        "/pipelines?": PIPELINES,
        "/jobs?": [job, job],
        "/repository/commits?all=true": [{ id: "sha-b", title: "fix: the build", author_name: "Grace" }],
    };
    const { fetchFn, answered } = naming(lists);
    const listed = () => forgeClientFor("gitlab", fetchFn).listRuns(GITLAB, 15);
    const first = await listed();
    expect(first).toMatchObject([
        { runId: 42, title: "feat: the graph", authorName: "Ada", authorAvatarUrl: "ada.png", trigger: "push" },
        { runId: 43, title: "fix: the build", authorName: "Grace" },
    ]);
    expect([await listed(), answered()]).toEqual([first, [200, 200, 200, 304, 304, 304]]);
    lists["/pipelines?"] = [{ ...PIPELINES[0], status: "failed" }, PIPELINES[1]];
    expect([(await listed())[0]?.status, answered()]).toEqual(["failed", [200, 304, 304]]);
});

test("gitlab's runs are still listed when neither naming read is allowed", async () => {
    const { fetchFn } = scriptedForge({ "GET /pipelines?": PIPELINES });
    const runs = await forgeClientFor("gitlab", fetchFn).listRuns(GITLAB, 15);
    expect(runs.map(({ runId, title }) => [runId, title])).toEqual([
        [42, undefined],
        [43, undefined],
    ]);
});

const EVERY_EVENT = ["workflow_run", "workflow_job", "issues", "issue_comment", "pull_request", "pull_request_review"];
const EVERY_FLAG = ["pipeline_events", "job_events", "issues_events", "confidential_issues_events", "merge_requests_events", "note_events", "confidential_note_events"];

// A hook registered before jobs, issues and pull requests were heard learns them in place, keeping its id, rather than
// being duplicated; one that hears everything is left alone, and one delivering elsewhere is not this sandbox's.
test("a hook is made once per delivery url, and one that hears less learns the rest", async () => {
    const spec = { url: "https://sandbox.example.com/ci/webhook", secret: "S" };
    const wired = async (host: "github" | "gitlab", hooks: unknown[]) => {
        const { fetchFn, calls } = scriptedForge({ "GET /hooks": hooks, "POST /hooks": {}, "PATCH /hooks/9": {}, "PUT /hooks/9": {} });
        await forgeClientFor(host, fetchFn).ensureHook(host === "github" ? GITHUB : GITLAB, spec);
        return calls.slice(1).map(({ ask, body }) => ({ ask, body }));
    };
    const elsewhere = { id: 8, url: "https://other/", config: { url: "https://other/" }, events: EVERY_EVENT };
    expect(await wired("github", [elsewhere])).toEqual([
        { ask: "POST /hooks", body: { name: "web", active: true, events: EVERY_EVENT, config: { url: spec.url, content_type: "json", secret: "S" } } },
    ]);
    expect(await wired("github", [{ id: 9, config: { url: spec.url }, events: EVERY_EVENT }])).toEqual([]);
    expect(await wired("github", [{ id: 9, config: { url: spec.url }, events: ["workflow_run"] }])).toEqual([{ ask: "PATCH /hooks/9", body: { add_events: EVERY_EVENT.slice(1) } }]);

    const settings = { url: spec.url, token: "S", ...Object.fromEntries(EVERY_FLAG.map((flag) => [flag, true])), push_events: false, enable_ssl_verification: true };
    expect(await wired("gitlab", [elsewhere])).toEqual([{ ask: "POST /hooks", body: settings }]);
    expect(await wired("gitlab", [{ ...settings, id: 9 }])).toEqual([]);
    expect(await wired("gitlab", [{ ...settings, id: 9, merge_requests_events: false }])).toEqual([{ ask: "PUT /hooks/9", body: settings }]);
});

test("only the hook delivering to the url is removed", async () => {
    const hooks = [8, 9].map((id) => ({ id, url: `u${id}`, config: { url: `u${id}` } }));
    for (const [host, project] of [["github", GITHUB], ["gitlab", GITLAB]] as const) {
        const { fetchFn, asks } = scriptedForge({ "GET /hooks": hooks, "DELETE /hooks/9": {} });
        await forgeClientFor(host, fetchFn).removeHook(project, "u9");
        expect(asks()).toEqual(["GET /hooks", "DELETE /hooks/9"]);
    }
});

test("a failed job names its id, the step that failed it, and gitlab's own reason; a gitlab job allowed to fail is none", async () => {
    const github = scriptedForge({
        "GET /actions/runs/41/jobs": {
            jobs: [
                { id: 4107, name: "verify-core", conclusion: "failure", steps: [{ name: "Run tests", conclusion: "failure" }], runner_name: "worker-2" },
                { id: 8, name: "lint", conclusion: "success", steps: [] },
            ],
        },
        "GET /check-runs/4107/annotations": [{ message: "Process completed with exit code 1." }],
    });
    expect(await forgeClientFor("github", github.fetchFn).failedSteps(GITHUB, 41)).toEqual([
        { job: "verify-core", id: 4107, step: "Run tests", steps: ["Run tests"], annotations: ["Process completed with exit code 1."], runner: "worker-2" },
    ]);
    const gitlab = scriptedForge({
        "GET /pipelines/42/jobs": [
            { id: 3, name: "test", allow_failure: false, failure_reason: "script_failure" },
            { id: 4, name: "flaky-e2e", allow_failure: true, failure_reason: "script_failure" },
        ],
    });
    expect(await forgeClientFor("gitlab", gitlab.fetchFn).failedSteps(GITLAB, 42)).toEqual([{ job: "test", id: 3, reason: "script_failure" }]);
});

// Actions reports a job past its time limit, and one no runner took, as cancelled: only its check run's annotations say
// which, and each is asked once.
test("a cancelled github job that ran out of time, or that no runner took, is a failed one with why; a plain cancel is none", async () => {
    const said = {
        9102: "The job has exceeded the maximum execution time of 15m0s",
        9103: "The job was not acquired by Runner of type hosted even after multiple attempts",
        9104: "The operation was canceled.",
    };
    const cancelled = Object.keys(said).map((id) => ({ id: Number(id), name: `job ${id}`, conclusion: "cancelled", steps: [] }));
    const { fetchFn, asks } = scriptedForge({
        "GET /actions/runs/91/jobs": { jobs: [{ id: 9101, name: "verify-core", conclusion: "success", steps: [] }, ...cancelled] },
        ...Object.fromEntries(Object.entries(said).map(([id, message]) => [`GET /check-runs/${id}/annotations`, [{ message }]])),
    });
    const client = forgeClientFor("github", fetchFn);
    const expected = [
        { job: "job 9102", id: 9102, reason: "timed_out", annotations: [said[9102]] },
        { job: "job 9103", id: 9103, reason: "runner_unavailable", annotations: [said[9103]] },
    ];
    expect([await client.failedSteps(GITHUB, 91), await client.failedSteps(GITHUB, 91)]).toEqual([expected, expected]);
    expect(asks().filter((ask) => ask.includes("/annotations"))).toHaveLength(3);
    expect(await client.passedJobs(GITHUB, 91)).toEqual(["verify-core"]);
});

test("a run's workflow is started again on its branch's head, not at its old commit", async () => {
    const github = scriptedForge({ "GET /actions/runs/92": { workflow_id: 5, head_branch: "main" }, "POST /actions/workflows/5/dispatches": {} });
    await forgeClientFor("github", github.fetchFn).dispatch(GITHUB, 92);
    expect(github.calls.at(-1)).toMatchObject({ ask: "POST /actions/workflows/5/dispatches", body: { ref: "main" } });
    const gitlab = scriptedForge({ "GET /pipelines/93": { ref: "main" }, "POST /pipeline": {} });
    await forgeClientFor("gitlab", gitlab.fetchFn).dispatch(GITLAB, 93);
    expect(gitlab.calls.at(-1)).toMatchObject({ ask: "POST /pipeline", body: { ref: "main" } });
});

const CI_YAML = `
jobs:
  preflight: {}
  verify-core:
    needs: preflight
    uses: ./.github/workflows/verify.yml
  release:
    uses: acme/shared/.github/workflows/release.yml@v2
`;

// An old run must be drawn from the graph it actually ran; its files never change at that commit, and a watched run is
// re-read every few seconds.
test("a run's workflow file and the ones it calls are read once, pinned to the run's sha or the ref a call names", async () => {
    const { fetchFn, asks } = scriptedForge({
        "GET /contents/.github/workflows/ci.yml?ref=deadbee": CI_YAML,
        "GET /contents/.github/workflows/verify.yml?ref=deadbee": "jobs: { verify: {} }",
        "GET /repos/acme/shared/contents/.github/workflows/release.yml?ref=v2": "jobs: { ship: {} }",
        "GET /actions/runs/7": { path: ".github/workflows/ci.yml", head_sha: "deadbee" },
    });
    const client = forgeClientFor("github", fetchFn);
    const source = await client.workflowSource(GITHUB, 7);
    expect([source?.root, Object.fromEntries(source?.called ?? [])]).toEqual([
        CI_YAML,
        { ".github/workflows/verify.yml": "jobs: { verify: {} }", "acme/shared/.github/workflows/release.yml@v2": "jobs: { ship: {} }" },
    ]);
    expect(await client.workflowSource(GITHUB, 7)).toEqual(source);
    expect(asks()).toHaveLength(4);
    // One that cannot be read is no graph, never a failed board.
    expect(await client.workflowSource(GITHUB, 9)).toBeUndefined();
});

// Actions sets started_at to the run's queue time even for a job that never started; that value must not reach the view
// as an elapsed-time anchor.
test("a github job that never started has no start, whatever Actions reports", async () => {
    const queuedAt = "2026-09-05T07:15:42Z";
    const { fetchFn } = scriptedForge({
        "GET /jobs?": {
            jobs: [
                { id: 1, name: "ci-audit", status: "completed", conclusion: "success", started_at: queuedAt, completed_at: "2026-09-05T07:17:31Z", html_url: null },
                { id: 2, name: "e2e", status: "queued", conclusion: null, started_at: queuedAt, completed_at: null, html_url: null },
            ],
        },
    });
    const startedAt = Date.parse(queuedAt);
    expect(await forgeClientFor("github", fetchFn).allJobs(GITHUB, 74)).toEqual([
        { name: "ci-audit", status: "success", startedAt, finishedAt: startedAt + 109_000, durationSeconds: 109 },
        { name: "e2e", status: "queued" },
    ]);
});

// The log is quoted into a prompt a model reads.
test("a job's log is plain text, not the runner's own bytes, and read whole unless asked for its end", async () => {
    const log = "\u001B[31mFAIL\u001B[0m src/a.test.ts\ninstalling 1/2\rinstalling 2/2\n";
    for (const [host, project] of [["github", GITHUB], ["gitlab", GITLAB]] as const) {
        const client = forgeClientFor(host, scriptedForge({ "GET /jobs/11/": log }).fetchFn);
        expect(await client.jobLog(project, 11, Number.POSITIVE_INFINITY)).toBe("FAIL src/a.test.ts\ninstalling 2/2\n");
        expect(await client.jobLog(project, 11, 15)).toBe("installing 2/2\n");
    }
});

// A Fix press waits on its run's job list before any agent exists, and the board's row read that list moments before.
test("a settled github run's job list is read once however many ways a fix reads it; one still moving, or re-run, goes out again", async () => {
    const listed = (last: string) => ({
        jobs: [
            { id: 7, name: "verify-core", status: "completed", conclusion: "failure" },
            { id: 8, name: "lint", status: last, conclusion: null },
        ].map((job) => ({ started_at: null, completed_at: null, html_url: null, ...job })),
    });
    const { fetchFn, asks } = scriptedForge({ "GET /runs/81/jobs": listed("completed"), "GET /runs/82/jobs": listed("in_progress"), "POST /runs/81/rerun": {} });
    const lists = (): number => asks().filter((ask) => ask.includes("/jobs?")).length;
    const client = forgeClientFor("github", fetchFn);
    const fix = (runId: number) => Promise.all([client.failedJobs(GITHUB, runId), client.failedSteps(GITHUB, runId)]);

    await client.allJobs(GITHUB, 81);
    expect((await fix(81))[0]).toEqual(["verify-core"]);
    expect(lists()).toBe(1);
    // The board's own read is never the kept copy.
    await client.allJobs(GITHUB, 81);
    expect(lists()).toBe(2);
    await client.rerun(GITHUB, 81);
    await fix(81);
    expect(lists()).toBe(3);

    await fix(82);
    expect(lists()).toBe(4);
    await fix(82);
    expect(lists()).toBe(5);
});

// GitHub answers a spent limit with the 403 a token without rights gets too: its headers tell them apart, or for the
// secondary limit, which can come without one, the docs its body links.
test("a spent rate limit is a refusal saying when it lifts; any other 403 is one with its status", async () => {
    const refusedBy = async (body: unknown, status: number, headers: Record<string, string>): Promise<unknown> => {
        const { fetchFn } = scriptedForge({ "GET /": Response.json(body, { status, headers }) });
        return forgeClientFor("github", fetchFn).listRuns(GITHUB, 5).catch((error: unknown) => error);
    };
    jest.useFakeTimers();
    try {
        const now = Date.now();
        const reset = Math.floor(now / 1000) + 3600;
        const docs = "https://docs.github.com/rest/using-the-rest-api/rate-limits-for-the-rest-api#about-secondary-rate-limits";
        expect(await refusedBy({}, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) })).toMatchObject({ name: "CiRateLimited", until: reset * 1000 });
        expect(await refusedBy({ message: "Slow down.", documentation_url: docs }, 403, {})).toMatchObject({ name: "CiRateLimited", until: now + 60_000 });
        expect(await refusedBy({}, 429, { "retry-after": "120" })).toMatchObject({ name: "CiRateLimited", until: now + 120_000 });
        expect(await refusedBy({ message: "Resource not accessible" }, 403, {})).toMatchObject({ name: "CiRefused", status: 403, message: expect.stringContaining("Resource not accessible") });
    } finally {
        jest.useRealTimers();
    }
});
