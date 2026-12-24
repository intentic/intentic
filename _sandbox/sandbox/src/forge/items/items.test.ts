import type { GitHost } from "../../capabilities/cli/git-access.js";
import { forgeClientFor } from "../client.js";
import type { FetchFn } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { forgeItemsFor } from "./items-client.js";
import { githubChecks, githubMergeMethod, githubReview } from "./github-items.js";
import { diffCounts, gitlabChecks, gitlabMergeable, gitlabReview } from "./gitlab-items.js";

/* The issues and pull requests of a mapped repository as each forge answers, against a scripted forge: never the real
   one, which these suites must not write to. */

const githubProject: ForgeProject = {
    repo: "intentic",
    project: "intentic/intentic",
    account: { provider: "github", host: "github.com", scheme: "https", apiBase: "https://api.github.com", token: "T", httpsUser: "x-access-token" } satisfies GitHost,
};
const gitlabProject: ForgeProject = {
    repo: "app",
    project: "group/app",
    account: { provider: "gitlab", host: "gitlab.example.com", scheme: "https", apiBase: "https://gitlab.example.com/api/v4", token: "T", httpsUser: "oauth2" } satisfies GitHost,
};

interface Call {
    readonly method: string;
    readonly url: string;
    readonly body?: string | undefined;
}
interface Scripted {
    readonly status?: number;
    readonly headers?: Record<string, string>;
    readonly body: unknown;
}

// Answers the first scripted `METHOD fragment` the call's URL contains; anything else is a 404.
const scriptedFetch = (script: readonly (readonly [string, Scripted])[], calls: Call[]): FetchFn => {
    const answer: FetchFn = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ method, url, body: init?.body === undefined || init.body === null ? undefined : String(init.body) });
        const hit = script.find(([key]) => {
            const [wantMethod = "", fragment = ""] = key.split(" ");
            return wantMethod === method && url.includes(fragment);
        });
        if (hit === undefined) {
            return new Response("not scripted", { status: 404 });
        }
        return new Response(JSON.stringify(hit[1].body), { status: hit[1].status ?? 200, headers: { "content-type": "application/json", ...hit[1].headers } });
    };
    return answer;
};

// intentic/intentic as GitHub's GraphQL answered on 2026-12-15, trimmed: an issue, and a bot pull request whose checks fail.
const GRAPHQL_ANSWER = {
    data: {
        repository: {
            issues: {
                totalCount: 3,
                nodes: [
                    {
                        number: 74,
                        title: "Turn ending in provider-outage records costUsd 0",
                        url: "https://github.com/intentic/intentic/issues/74",
                        body: "## Summary",
                        createdAt: "2026-12-15T12:28:15Z",
                        updatedAt: "2026-12-15T12:28:15Z",
                        author: { login: "radarsu", kind: "User", databaseId: 9 },
                        authorAssociation: "MEMBER",
                        labels: { nodes: [{ name: "bug" }] },
                        assignees: { nodes: [] },
                        comments: { totalCount: 0 },
                    },
                ],
            },
            pullRequests: {
                totalCount: 1,
                nodes: [
                    {
                        number: 70,
                        title: "chore(engines): bump codex",
                        url: "https://github.com/intentic/intentic/pull/70",
                        body: null,
                        createdAt: "2026-12-13T19:53:27Z",
                        updatedAt: "2026-12-14T22:17:37Z",
                        isDraft: false,
                        author: null,
                        authorAssociation: "NONE",
                        labels: { nodes: [] },
                        assignees: { nodes: [{ login: "radarsu" }] },
                        comments: { totalCount: 1 },
                        headRefName: "engines/bump",
                        headRefOid: "f80dfef995fb0ac94fb19cba6cb036cfb527a652",
                        baseRefName: "main",
                        mergeable: "UNKNOWN",
                        mergeStateStatus: "UNKNOWN",
                        reviewDecision: "REVIEW_REQUIRED",
                        reviewRequests: { nodes: [{ requestedReviewer: { login: "radarsu" } }, { requestedReviewer: {} }] },
                        commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
                    },
                ],
            },
        },
    },
};

describe("github", () => {
    it("lists what is open in one query, a pull request's checks, review and reviewers in it, and says when more are open", async () => {
        const calls: Call[] = [];
        const listed = await forgeItemsFor("github", scriptedFetch([["POST /graphql", { body: GRAPHQL_ANSWER }]], calls)).list(githubProject);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(calls[0]?.body ?? "{}").variables).toEqual({ owner: "intentic", name: "intentic", first: 100 });
        // A team asked to review needs `read:org`, which would fail the whole query: the query never names one.
        expect(JSON.parse(calls[0]?.body ?? "{}").query).not.toContain("Team");
        expect(listed.issues).toEqual([
            {
                number: 74,
                title: "Turn ending in provider-outage records costUsd 0",
                url: "https://github.com/intentic/intentic/issues/74",
                author: "radarsu",
                association: "MEMBER",
                labels: ["bug"],
                assignees: [],
                createdAt: Date.parse("2026-12-15T12:28:15Z"),
                updatedAt: Date.parse("2026-12-15T12:28:15Z"),
                comments: 0,
                body: "## Summary",
                parameters: [
                    { name: "github.account", value: "9", what: "GitHub account", shown: "radarsu", size: "one", trusted: "writes to the repository" },
                    { name: "github.repository", value: "intentic/intentic", what: "GitHub repository", size: "place" },
                ],
            },
        ]);
        expect(listed.pulls[0]).toMatchObject({
            number: 70,
            body: "",
            assignees: ["radarsu"],
            draft: false,
            head: "engines/bump",
            base: "main",
            headSha: "f80dfef995fb0ac94fb19cba6cb036cfb527a652",
            mergeable: "unknown",
            mergeState: "unknown",
            review: "required",
            reviewers: ["radarsu"],
            checks: "failure",
        });
        expect(listed.pulls[0]?.author).toBeUndefined();
        expect(listed.truncated).toBe(true);
    });

    // What an agent may flag, and whom nobody may: by the account's number, which a new login does not change.
    it("names whose fork a pull request is on, and trusts a bot and whoever has a branch in the repository itself", async () => {
        const [pull] = GRAPHQL_ANSWER.data.repository.pullRequests.nodes;
        const by = (login: string, databaseId: number, kind = "User") => ({ login, databaseId, kind });
        const pulls = [
            { ...pull, number: 1, author: by("mallory", 66), isCrossRepository: true, headRepositoryOwner: by("link-farm", 77, "Organization") },
            { ...pull, number: 2, author: by("dependabot", 5, "Bot"), isCrossRepository: false, headRepositoryOwner: by("intentic", 1, "Organization") },
            { ...pull, number: 3, author: by("new-hire", 8), isCrossRepository: false, headRepositoryOwner: by("intentic", 1, "Organization") },
            // The same new hire from a fork: the branch above says they write here.
            { ...pull, number: 4, author: by("new-hire", 8), isCrossRepository: true, headRepositoryOwner: by("new-hire", 8) },
            // An account that is gone names nobody.
            { ...pull, number: 5, author: null, isCrossRepository: true, headRepositoryOwner: null },
        ];
        const body = { data: { repository: { issues: { totalCount: 0, nodes: [] }, pullRequests: { totalCount: pulls.length, nodes: pulls } } } };
        const listed = await forgeItemsFor("github", scriptedFetch([["POST /graphql", { body }]], [])).list(githubProject);
        const who = Object.fromEntries(
            listed.pulls.map(({ number, parameters }) => [number, (parameters ?? []).filter(({ size }) => size === "one").map(({ name, value, trusted }) => `${name}=${value}${trusted === undefined ? "" : " trusted"}`)]),
        );
        expect(who).toEqual({
            1: ["github.account=66", "github.fork-owner=77"],
            2: ["github.account=5 trusted"],
            3: ["github.account=8 trusted"],
            4: ["github.account=8 trusted", "github.fork-owner=8 trusted"],
            5: [],
        });
    });

    it("says why when GitHub answers the query with errors and no repository", async () => {
        const refused = { data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] };
        await expect(forgeItemsFor("github", scriptedFetch([["POST /graphql", { body: refused }]], [])).list(githubProject)).rejects.toThrow("Could not resolve to a Repository");
    });

    it("reads a pull request whole: its comments, its state and what it changes", async () => {
        const fetchFn = scriptedFetch(
            [
                ["GET /issues/70/comments", { body: [{ user: { login: "drive-by", id: 66, type: "User" }, author_association: "NONE", body: "nice", created_at: "2026-12-14T00:00:00Z", html_url: "c1" }, { user: null, body: null, created_at: "2026-12-14T01:00:00Z" }] }],
                ["GET /pulls/70/files", { body: [{ filename: "a.ts", additions: 3, deletions: 1, status: "modified" }] }],
                ["GET /pulls/70", { body: { state: "closed", merged: true, body: "why", changed_files: 1, additions: 3, deletions: 1 } }],
            ],
            [],
        );
        expect(await forgeItemsFor("github", fetchFn).read(githubProject, "pull", 70)).toEqual({
            state: "merged",
            body: "why",
            comments: [
                { author: "drive-by", association: "NONE", body: "nice", createdAt: Date.parse("2026-12-14T00:00:00Z"), url: "c1", parameters: [{ name: "github.account", value: "66", what: "GitHub account", shown: "drive-by", size: "one" }] },
                { body: "", createdAt: Date.parse("2026-12-14T01:00:00Z") },
            ],
            diff: { files: 1, additions: 3, deletions: 1, changed: [{ path: "a.ts", additions: 3, deletions: 1, status: "modified" }] },
        });
    });

    it("comments, closes with a comment first and reopens through REST, a pull request by its own path", async () => {
        const calls: Call[] = [];
        const client = forgeItemsFor("github", scriptedFetch([["POST /issues/", { body: {} }], ["PATCH /", { body: {} }]], calls));
        await client.comment(githubProject, "issue", 72, "On it.");
        await client.close(githubProject, "pull", 70, "Superseded.");
        await client.reopen(githubProject, "issue", 72);
        expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com/repos/intentic/intentic", "")} ${call.body ?? ""}`)).toEqual([
            `POST /issues/72/comments {"body":"On it."}`,
            `POST /issues/70/comments {"body":"Superseded."}`,
            `PATCH /pulls/70 {"state":"closed"}`,
            `PATCH /issues/72 {"state":"open"}`,
        ]);
    });

    it("merges the way the repository allows, held to the head the person saw; a refusal is answered in GitHub's words", async () => {
        const calls: Call[] = [];
        const merged = await forgeItemsFor(
            "github",
            scriptedFetch(
                [
                    ["PUT /pulls/71/merge", { body: { sha: "m", merged: true, message: "Pull Request successfully merged" } }],
                    ["GET /repos/intentic/intentic", { body: { allow_merge_commit: false, allow_squash_merge: true } }],
                ],
                calls,
            ),
        ).merge(githubProject, 71, { sha: "h" });
        expect(merged).toEqual({ merged: true, sha: "m", message: "Pull Request successfully merged" });
        expect(JSON.parse(calls.at(-1)?.body ?? "{}")).toEqual({ merge_method: "squash", sha: "h" });
        const refused = await forgeItemsFor("github", scriptedFetch([["PUT /pulls/71/merge", { status: 409, body: { message: "Head branch was modified." } }]], [])).merge(githubProject, 71, {
            sha: "h",
            method: "merge",
        });
        expect(refused).toEqual({ merged: false, message: "Head branch was modified." });
    });

    it("reads the account's own login", async () => {
        expect(await forgeItemsFor("github", scriptedFetch([["GET /user", { body: { login: "radarsu" } }]], [])).login(githubProject.account)).toBe("radarsu");
    });

    it("collapses GitHub's words onto the board's", () => {
        expect(["SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED", undefined].map(githubChecks)).toEqual(["success", "failure", "failure", "pending", "pending", "none"]);
        expect(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", null].map(githubReview)).toEqual(["approved", "changes-requested", "required", "none"]);
        expect(githubMergeMethod({})).toBe("merge");
        expect(githubMergeMethod({ allow_merge_commit: false, allow_squash_merge: false })).toBe("rebase");
    });
});

// 2026-12-22: twelve repositories were queried every five minutes, 2,220 times a day, nearly always for the same answer.
describe("a github repository nothing moves in", () => {
    interface Issue {
        readonly number: number;
        readonly updated: string;
        readonly title: string;
    }
    // GitHub as both of its doors answer for one repository: the REST list names itself by what it says.
    const github = () => {
        const calls: string[] = [];
        const world = { issues: [{ number: 74, updated: "2026-12-15T12:28:15Z", title: "First" }] as readonly Issue[], pulls: [] as readonly number[], checks: "PENDING", queried: undefined as readonly Issue[] | undefined, list: 200 };
        const [node] = GRAPHQL_ANSWER.data.repository.issues.nodes;
        const [pull] = GRAPHQL_ANSWER.data.repository.pullRequests.nodes;
        const fetchFn: FetchFn = async (input, init) => {
            if (String(input).endsWith("/graphql")) {
                calls.push("query");
                const issues = (world.queried ?? world.issues).map(({ number, updated, title }) => ({ ...node, number, title, updatedAt: updated }));
                const pulls = world.pulls.map((number) => ({ ...pull, number, commits: { nodes: [{ commit: { statusCheckRollup: { state: world.checks } } }] } }));
                return Response.json({ data: { repository: { issues: { totalCount: issues.length, nodes: issues }, pullRequests: { totalCount: pulls.length, nodes: pulls } } } });
            }
            if (world.list !== 200) {
                calls.push(`list ${world.list}`);
                return new Response("no", { status: world.list });
            }
            const rows = [...world.issues.map(({ number, updated, title }) => ({ number, title, updated_at: updated })), ...world.pulls.map((number) => ({ number, updated_at: "2026-12-14T22:17:37Z", pull_request: {} }))];
            const etag = `W/"${JSON.stringify(rows)}"`;
            const same = new Headers(init?.headers).get("if-none-match") === etag;
            calls.push(same ? "list 304" : "list 200");
            return same ? new Response(null, { status: 304 }) : Response.json(rows, { headers: { etag } });
        };
        const asked = async (project = githubProject): Promise<{ readonly calls: readonly string[]; readonly listed: Awaited<ReturnType<ReturnType<typeof forgeItemsFor>["list"]>> }> => {
            const listed = await forgeItemsFor("github", fetchFn).list(project);
            return { calls: calls.splice(0), listed };
        };
        return { world, asked };
    };

    it("is asked only whether anything moved, and queried again the moment something did", async () => {
        const { world, asked } = github();
        expect((await asked()).calls).toEqual(["query"]);
        const first = await asked();
        expect(first.calls).toEqual(["list 200", "query"]);
        for (let round = 0; round < 5; round += 1) {
            expect(await asked()).toEqual({ calls: ["list 304"], listed: first.listed });
        }
        // Another account's token hears for itself.
        expect((await asked({ ...githubProject, account: { ...githubProject.account, token: "another" } })).calls).toEqual(["query"]);

        // A rename moves nothing else on the row: the list still names itself anew.
        world.issues = [{ number: 74, updated: "2026-12-15T12:28:15Z", title: "Renamed" }];
        const renamed = await asked();
        expect([renamed.calls, renamed.listed.issues[0]?.title]).toEqual([["list 200", "query"], "Renamed"]);
        world.issues = [...world.issues, { number: 75, updated: "2026-12-16T00:00:00Z", title: "Second" }];
        expect((await asked()).listed.issues).toHaveLength(2);
        expect((await asked()).calls).toEqual(["list 304"]);
    });

    it("is queried every time once a pull request opens in it, whose checks move without its row moving", async () => {
        const { world, asked } = github();
        await asked();
        await asked();
        world.pulls = [80];
        const opened = await asked();
        expect([opened.calls, opened.listed.pulls.map((pull) => [pull.number, pull.checks])]).toEqual([["list 200", "query"], [[80, "pending"]]]);
        world.checks = "FAILURE";
        const checked = await asked();
        expect([checked.calls, checked.listed.pulls.map((pull) => pull.checks)]).toEqual([["query"], ["failure"]]);
        // Closed again, it is back to being asked about.
        world.pulls = [];
        expect((await asked()).calls).toEqual(["query"]);
        expect((await asked()).calls).toEqual(["list 200", "query"]);
        expect((await asked()).calls).toEqual(["list 304"]);
    });

    it("is never answered from a query that had not heard yet of what its list already says", async () => {
        const { world, asked } = github();
        await asked();
        world.queried = world.issues;
        world.issues = [{ number: 74, updated: "2026-12-17T00:00:00Z", title: "Reworded" }];
        expect((await asked()).listed.issues[0]?.title).toBe("First");
        world.queried = undefined;
        const caught = await asked();
        expect([caught.calls, caught.listed.issues[0]?.title]).toEqual([["list 200", "query"], "Reworded"]);
        expect((await asked()).calls).toEqual(["list 304"]);
    });

    it("is asked for its list once where it has none, and queried where the list is refused", async () => {
        const off = github();
        off.world.list = 410;
        await off.asked();
        expect((await off.asked()).calls).toEqual(["list 410", "query"]);
        expect((await off.asked()).calls).toEqual(["query"]);
        const refused = github();
        refused.world.list = 403;
        await refused.asked();
        expect((await refused.asked()).calls).toEqual(["list 403", "query"]);
        refused.world.list = 200;
        await refused.asked();
        expect((await refused.asked()).calls).toEqual(["list 304"]);
    });
});

// The board read every repository every five minutes however many times the forge had said the token was spent, and never
// told CI, which shares it.
describe("an account whose limit is spent", () => {
    const lifts = Math.floor(Date.now() / 1000) + 3_600;
    const spentHeaders = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(lifts) };
    const SPENT = { status: 403, headers: spentHeaders, body: { message: "API rate limit exceeded" } };
    const urls = (calls: readonly Call[]): string[] => calls.map(({ url }) => new URL(url).pathname);

    it("is not asked again until it lifts, by the board or by CI, whichever heard it", async () => {
        const calls: Call[] = [];
        const fetchFn = scriptedFetch([["GET ", SPENT]], calls);
        await expect(forgeItemsFor("github", fetchFn).read(githubProject, "issue", 74)).rejects.toMatchObject({ name: "CiRateLimited", until: lifts * 1000 });
        const asks = [
            forgeItemsFor("github", fetchFn).read(githubProject, "pull", 70),
            forgeItemsFor("github", fetchFn).login(githubProject.account),
            forgeItemsFor("github", fetchFn).alerts?.(githubProject),
            forgeItemsFor("github", fetchFn).merge(githubProject, 70, {}),
            forgeClientFor("github", fetchFn).listRuns(githubProject, 5),
        ];
        for (const refused of await Promise.allSettled(asks)) {
            expect(refused).toMatchObject({ status: "rejected", reason: { name: "CiRateLimited", until: lifts * 1000 } });
        }
        expect(urls(calls)).toEqual(["/repos/intentic/intentic/issues/74/comments"]);
        // Another account's limit is its own.
        await expect(forgeItemsFor("github", fetchFn).login({ ...githubProject.account, token: "another" })).rejects.toThrow("GitHub's own account");
        expect(calls).toHaveLength(2);
    });

    it("waits on gitlab too, whose open lists count against the one limit", async () => {
        const calls: Call[] = [];
        const fetchFn = scriptedFetch([["GET ", { status: 429, headers: { "ratelimit-reset": String(lifts) }, body: {} }]], calls);
        await expect(forgeItemsFor("gitlab", fetchFn).list(gitlabProject)).rejects.toMatchObject({ until: lifts * 1000 });
        await expect(forgeClientFor("gitlab", fetchFn).listRuns(gitlabProject, 5)).rejects.toMatchObject({ until: lifts * 1000 });
        expect(calls).toHaveLength(1);
    });

    // GitHub says a spent GraphQL limit as a 200 whose errors say so, and counts it apart from REST's.
    it("is told of github's query limit by a 200, and holds back the query alone", async () => {
        const calls: Call[] = [];
        const errors = { data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit already exceeded for user ID 1." }] };
        const fetchFn = scriptedFetch([["POST /graphql", { headers: spentHeaders, body: errors }], ["GET /user", { body: { login: "radarsu" } }]], calls);
        await expect(forgeItemsFor("github", fetchFn).list(githubProject)).rejects.toMatchObject({ name: "CiRateLimited", until: lifts * 1000 });
        await expect(forgeItemsFor("github", fetchFn).list(githubProject)).rejects.toMatchObject({ name: "CiRateLimited" });
        expect(await forgeItemsFor("github", fetchFn).login(githubProject.account)).toBe("radarsu");
        expect(urls(calls)).toEqual(["/graphql", "/user"]);
    });

    it("still answers github's open list from the query when REST's limit is the one spent, asking REST once", async () => {
        const calls: Call[] = [];
        const quiet = { data: { repository: { issues: { totalCount: 0, nodes: [] }, pullRequests: { totalCount: 0, nodes: [] } } } };
        const fetchFn = scriptedFetch([["POST /graphql", { body: quiet }], ["GET ", SPENT]], calls);
        for (let round = 0; round < 3; round += 1) {
            expect((await forgeItemsFor("github", fetchFn).list(githubProject)).issues).toEqual([]);
        }
        expect(urls(calls)).toEqual(["/graphql", "/repos/intentic/intentic/issues", "/graphql", "/graphql"]);
    });
});

describe("github's security alerts", () => {
    // intentic/intentic's alert 1032 as GitHub answered on 2026-12-22, trimmed; the malware one is GitHub's documented shape.
    const scanned = (number: number, rule: object = { security_severity_level: "high" }) => ({
        number,
        html_url: `https://github.com/intentic/intentic/security/code-scanning/${number}`,
        rule: { id: "js/remote-property-injection", severity: "warning", ...rule },
        most_recent_instance: { message: { text: "A property name to write to depends on a user-provided value.\nA property name to write to depends on a user-provided value." }, location: { path: "src/appsRoute.ts", start_line: 39 } },
    });
    const malware = {
        number: 160,
        html_url: "https://github.com/intentic/intentic/security/dependabot/160",
        dependency: { package: { ecosystem: "npm", name: "evil-pkg" }, manifest_path: "pnpm-lock.yaml" },
        security_advisory: { summary: "Malware in evil-pkg", classification: "malware" },
        security_vulnerability: { severity: "critical", vulnerable_version_range: ">= 0" },
    };

    it("reads the open malware and code scanning alerts, a rule with no security severity placed by its own", async () => {
        const calls: Call[] = [];
        const script = [
            ["GET /dependabot/alerts?classification=malware&state=open", { body: [malware] }],
            ["GET /code-scanning/alerts?page=1&state=open", { body: [scanned(1032), scanned(19, { security_severity_level: null, severity: "error" })] }],
        ] as const;
        const alerts = await forgeItemsFor("github", scriptedFetch(script, calls)).alerts?.(githubProject);
        expect(calls).toHaveLength(2);
        expect(alerts).toEqual([
            { kind: "malware", number: 160, rule: "evil-pkg", severity: "critical", message: "Malware in evil-pkg (affected: >= 0)", path: "pnpm-lock.yaml", url: malware.html_url },
            {
                kind: "code-scanning",
                number: 1032,
                rule: "js/remote-property-injection",
                severity: "high",
                message: "A property name to write to depends on a user-provided value.",
                path: "src/appsRoute.ts",
                line: 39,
                url: "https://github.com/intentic/intentic/security/code-scanning/1032",
            },
            expect.objectContaining({ number: 19, severity: "medium" }),
        ]);
    });

    it("reads on past a full page, so an alert already handed out is never taken for closed", async () => {
        const full = Array.from({ length: 100 }, (_, index) => scanned(index + 1));
        const script = [
            ["GET /dependabot/alerts", { body: [] }],
            ["GET /code-scanning/alerts?page=1&", { body: full }],
            ["GET /code-scanning/alerts?page=2&", { body: [scanned(101)] }],
        ] as const;
        expect(await forgeItemsFor("github", scriptedFetch(script, [])).alerts?.(githubProject)).toHaveLength(101);
    });

    it("reads a scanner switched off as no alerts, and a token that may not read them as GitHub's refusal", async () => {
        const off = [
            ["GET /dependabot/alerts", { status: 403, body: { message: "Dependabot alerts are disabled for this repository." } }],
            ["GET /code-scanning/alerts", { status: 404, body: { message: "no analysis found" } }],
        ] as const;
        expect(await forgeItemsFor("github", scriptedFetch(off, [])).alerts?.(githubProject)).toEqual([]);
        const barred = [["GET /dependabot/alerts", { status: 403, body: { message: "Resource not accessible by personal access token" } }]] as const;
        await expect(forgeItemsFor("github", scriptedFetch(barred, [])).alerts?.(githubProject)).rejects.toThrow("Resource not accessible");
    });
});

describe("gitlab", () => {
    const request = {
        iid: 9,
        title: "Add a thing",
        web_url: "https://gitlab.example.com/group/app/-/merge_requests/9",
        description: "desc",
        created_at: "2026-12-10T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
        author: { username: "dev", id: 40 },
        source_project_id: 900,
        target_project_id: 7,
        labels: ["feature"],
        assignees: [],
        user_notes_count: 2,
        draft: false,
        source_branch: "feature/x",
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
        detailed_merge_status: "not_approved",
        reviewers: [{ username: "owner" }],
    };

    it("lists open issues and merge requests, reads each merge request's head pipeline, and says when more are open", async () => {
        const calls: Call[] = [];
        const listed = await forgeItemsFor(
            "gitlab",
            scriptedFetch(
                [
                    ["GET /issues?", { body: [{ ...request, iid: 3, title: "Broken", description: null }], headers: { "x-next-page": "2" } }],
                    ["GET /merge_requests?", { body: [request] }],
                    ["GET /merge_requests/9", { body: { head_pipeline: { status: "failed" } } }],
                    ["GET /members/all?", { body: [{ id: 41, access_level: 40 }] }],
                ],
                calls,
            ),
        ).list(gitlabProject);
        expect(calls[0]?.url).toContain("/projects/group%2Fapp/issues?state=opened&order_by=updated_at&sort=desc&per_page=100");
        expect(listed.issues).toEqual([
            {
                number: 3,
                title: "Broken",
                url: request.web_url,
                author: "dev",
                labels: ["feature"],
                assignees: [],
                createdAt: Date.parse("2026-12-10T00:00:00Z"),
                updatedAt: Date.parse("2026-12-11T00:00:00Z"),
                comments: 2,
                body: "",
                // A merge request's fields on an issue: only a merge request is read for a fork.
                parameters: [
                    { name: "gitlab.account", value: "40", what: "GitLab account", shown: "dev", size: "one" },
                    { name: "gitlab.repository", value: "group/app", what: "GitLab repository", size: "place" },
                ],
            },
        ]);
        expect(listed.pulls[0]?.parameters?.map(({ name, value }) => `${name}=${value}`)).toEqual(["gitlab.account=40", "gitlab.fork=900", "gitlab.repository=group/app"]);
        expect(listed.pulls[0]).toMatchObject({ number: 9, head: "feature/x", base: "main", headSha: "abc", mergeable: "mergeable", review: "required", reviewers: ["owner"], checks: "failure" });
        expect(listed.truncated).toBe(true);
    });

    it("reads a merge request whole, its system notes left out and its diff counted", async () => {
        const fetchFn = scriptedFetch(
            [
                [
                    "GET /merge_requests/9/notes",
                    {
                        body: [
                            { id: 1, body: "assigned to @owner", author: { username: "dev" }, created_at: "2026-12-10T00:00:00Z", system: true },
                            { id: 2, body: "Looks good", author: { username: "owner", id: 41 }, created_at: "2026-12-10T01:00:00Z", system: false },
                        ],
                    },
                ],
                ["GET /merge_requests/9/diffs", { body: [{ new_path: "a.ts", new_file: true, diff: "@@ -0,0 +1,2 @@\n+one\n+two\n" }] }],
                ["GET /merge_requests/9", { body: { ...request, state: "opened" } }],
                ["GET /members/all?", { body: [{ id: 41, access_level: 40 }, { id: 40, access_level: 20 }] }],
            ],
            [],
        );
        expect(await forgeItemsFor("gitlab", fetchFn).read(gitlabProject, "pull", 9)).toEqual({
            state: "open",
            body: "desc",
            comments: [{ author: "owner", body: "Looks good", createdAt: Date.parse("2026-12-10T01:00:00Z"), url: `${request.web_url}#note_2`, parameters: [{ name: "gitlab.account", value: "41", what: "GitLab account", shown: "owner", size: "one", trusted: "writes to the repository" }] }],
            diff: { files: 1, additions: 2, deletions: 0, changed: [{ path: "a.ts", additions: 2, deletions: 0, status: "added" }] },
        });
    });

    it("comments, closes and reopens by state event, an issue and a merge request each by its own path", async () => {
        const calls: Call[] = [];
        const client = forgeItemsFor("gitlab", scriptedFetch([["POST /notes", { body: {} }], ["PUT /", { body: {} }]], calls));
        await client.close(gitlabProject, "issue", 3, "Fixed in abc.");
        await client.reopen(gitlabProject, "pull", 9);
        expect(calls.map((call) => `${call.method} ${call.url.replace("https://gitlab.example.com/api/v4/projects/group%2Fapp", "")} ${call.body ?? ""}`)).toEqual([
            `POST /issues/3/notes {"body":"Fixed in abc."}`,
            `PUT /issues/3 {"state_event":"close"}`,
            `PUT /merge_requests/9 {"state_event":"reopen"}`,
        ]);
    });

    it("merges as the project squashes by default, and answers a refusal in GitLab's words", async () => {
        const calls: Call[] = [];
        const merged = await forgeItemsFor(
            "gitlab",
            scriptedFetch(
                [
                    ["PUT /merge_requests/9/merge", { body: { state: "merged", merge_commit_sha: "m" } }],
                    ["GET /projects/group%2Fapp", { body: { squash_option: "default_on" } }],
                ],
                calls,
            ),
        ).merge(gitlabProject, 9, { sha: "abc" });
        expect(merged).toEqual({ merged: true, sha: "m" });
        expect(JSON.parse(calls.at(-1)?.body ?? "{}")).toEqual({ squash: true, sha: "abc" });
        const refused = await forgeItemsFor("gitlab", scriptedFetch([["PUT /merge_requests/9/merge", { status: 406, body: { message: "Branch cannot be merged" } }]], [])).merge(gitlabProject, 9, {
            method: "merge",
        });
        expect(refused).toEqual({ merged: false, message: "Branch cannot be merged" });
    });

    it("collapses GitLab's words onto the board's", () => {
        expect(["success", "failed", "running", "manual", "canceled", undefined].map(gitlabChecks)).toEqual(["success", "failure", "pending", "none", "none", "none"]);
        expect(gitlabMergeable({ has_conflicts: true })).toBe("conflicting");
        expect(gitlabMergeable({ detailed_merge_status: "checking" })).toBe("unknown");
        expect(gitlabMergeable({ detailed_merge_status: "mergeable" })).toBe("mergeable");
        expect(gitlabReview("requested_changes")).toBe("changes-requested");
        expect(diffCounts("--- a\n+++ b\n@@\n-x\n+y\n+z")).toEqual({ additions: 2, deletions: 1 });
    });
});
