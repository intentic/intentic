import type { CiDeploymentReport } from "@intentic/sandbox-contract/schemas/ci";
import { forgeClientFor } from "./client.js";
import { GITHUB, GITLAB, scriptedForge } from "./forge.testing.js";
import { reportDeployment } from "./forge-deployments.js";
import { CiRateLimited } from "./refusals.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const REPORT: CiDeploymentReport = {
    repo: "web",
    sha: SHA,
    environment: "staging",
    state: "in_progress",
    production: false,
    description: "Deploying 01234567 by Intentic",
    environmentUrl: "https://staging.example.com",
    logUrl: "https://box.example.dev/log",
};

test("GitHub gets a deployment of the commit and its first status; a later state goes to the deployment it names", async () => {
    const { fetchFn, calls } = scriptedForge({ "POST /": { id: 42 } });
    const answer = { deploymentId: 42, url: "https://github.com/acme/web/deployments/staging" };
    expect(await reportDeployment([GITHUB], REPORT, fetchFn)).toEqual(answer);
    expect(await reportDeployment([GITHUB], { ...REPORT, state: "failure", description: "web did not come up", deploymentId: 42 }, fetchFn)).toEqual(answer);
    const urls = { environment_url: REPORT.environmentUrl, log_url: REPORT.logUrl };
    expect(calls.map(({ ask, body }) => ({ ask, body }))).toEqual([
        {
            ask: "POST /deployments",
            body: {
                ref: SHA,
                environment: "staging",
                description: REPORT.description,
                auto_merge: false,
                required_contexts: [],
                transient_environment: false,
                production_environment: false,
            },
        },
        { ask: "POST /deployments/42/statuses", body: { state: "in_progress", description: REPORT.description, ...urls } },
        { ask: "POST /deployments/42/statuses", body: { state: "failure", description: "web did not come up", ...urls } },
    ]);
});

test("GitLab gets a deploy/<environment> commit status in its own words, on the page its instance is served at", async () => {
    const { fetchFn, calls } = scriptedForge({ "POST /": {} });
    // An instance under a path of its host, whose pages carry that path too.
    const served = { ...GITLAB, repo: "web", account: { ...GITLAB.account, apiBase: "https://gitlab.example.com/git/api/v4" } };
    expect(await reportDeployment([served], { ...REPORT, state: "inactive" }, fetchFn)).toEqual({ url: `https://gitlab.example.com/git/group/app/-/commit/${SHA}` });
    expect(calls[0]?.body).toEqual({ state: "canceled", name: "deploy/staging", description: REPORT.description, target_url: REPORT.logUrl });
});

test("a token the forge refuses is FORBIDDEN in the forge's words, saying what to give it; any other refusal is the forge's", async () => {
    const refusing = (status: number, message: string) => reportDeployment([GITHUB], REPORT, scriptedForge({ "POST /": Response.json({ message }, { status }) }).fetchFn);
    await expect(refusing(403, "Resource not accessible")).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/Resource not accessible.*Deployments: write/u) });
    await expect(refusing(400, "Cannot transition")).rejects.toMatchObject({ code: "BAD_GATEWAY", message: expect.stringContaining("Cannot transition") });
    const { fetchFn, calls } = scriptedForge({});
    await expect(reportDeployment([GITLAB], REPORT, fetchFn)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(calls).toEqual([]);
});

test("a CI cooldown still allows deployments and repository creation on the same account", async () => {
    const { fetchFn, asks } = scriptedForge({
        "GET /actions/runs": new Response("slow down", { status: 429, headers: { "retry-after": "60" } }),
        "POST /user/repos": { clone_url: "https://github.com/acme/new.git" },
        "POST /deployments/42/statuses": {},
    });
    const client = forgeClientFor("github", fetchFn);
    await expect(client.listRuns(GITHUB, 1)).rejects.toBeInstanceOf(CiRateLimited);
    await reportDeployment([GITHUB], { ...REPORT, deploymentId: 42 }, fetchFn);
    await client.createRepository(GITHUB.account, "new", undefined, () => {});
    await expect(client.listRuns(GITHUB, 1)).rejects.toBeInstanceOf(CiRateLimited);
    expect(asks()).toEqual(["GET /actions/runs?per_page=1", "POST /deployments/42/statuses", "POST /user/repos"]);
});
