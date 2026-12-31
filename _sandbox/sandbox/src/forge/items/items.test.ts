import { forgeClientFor } from "../client.js";
import { GITHUB, GITLAB, scriptedForge } from "../forge.testing.js";
import type { FetchFn } from "../http.js";
import { forgeItemsFor } from "./items-client.js";

/* The issues and pull requests of a mapped repository as each forge answers, against a scripted forge: never the real
   one, which these suites must not write to. */

const github = (script: Record<string, unknown>) => {
    const forge = scriptedForge(script);
    return { ...forge, client: forgeItemsFor("github", forge.fetchFn) };
};
const gitlab = (script: Record<string, unknown>) => {
    const forge = scriptedForge(script);
    return { ...forge, client: forgeItemsFor("gitlab", forge.fetchFn) };
};

// A repository as GitHub's GraphQL answered on 2026-12-15, trimmed: an issue, and a bot pull request whose checks fail.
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
        const { client, calls } = github({ "POST /graphql": GRAPHQL_ANSWER });
        const listed = await client.list(GITHUB);
        expect(calls.map(({ ask, body }) => [ask, body])).toEqual([["POST /graphql", { query: expect.any(String), variables: { owner: "acme", name: "web", first: 100 } }]]);
        // A team asked to review needs `read:org`, which would fail the whole query: the query never names one.
        expect(JSON.stringify(calls[0]?.body)).not.toContain("Team");
        const at = Date.parse("2026-12-15T12:28:15Z");
        expect(listed.issues).toEqual([
            {
                number: 74,
                title: "Turn ending in provider-outage records costUsd 0",
                url: "https://github.com/intentic/intentic/issues/74",
                author: "radarsu",
                association: "MEMBER",
                labels: ["bug"],
                assignees: [],
                createdAt: at,
                updatedAt: at,
                comments: 0,
                body: "## Summary",
                parameters: [
                    { name: "github.account", value: "9", what: "GitHub account", shown: "radarsu", size: "one", trusted: "writes to the repository" },
                    { name: "github.repository", value: "acme/web", what: "GitHub repository", size: "place" },
                ],
            },
        ]);
        expect(listed.pulls).toMatchObject([
            {
                number: 70,
                body: "",
                assignees: ["radarsu"],
                draft: false,
                head: "engines/bump",
                base: "main",
                headSha: "f80dfef995fb0ac94fb19cba6cb036cfb527a652",
                mergeable: "unknown",
                review: "required",
                reviewers: ["radarsu"],
                checks: "failure",
            },
        ]);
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
        const listed = await github({ "POST /graphql": body }).client.list(GITHUB);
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
        expect(listed.pulls.filter(({ bot }) => bot === true).map(({ number }) => number)).toEqual([2]);
    });

    it("says why when GitHub answers the query with errors and no repository", async () => {
        const { client } = github({ "POST /graphql": { data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] } });
        await expect(client.list(GITHUB)).rejects.toThrow("Could not resolve to a Repository");
    });

    it("reads a pull request whole: its comments, its state and what it changes", async () => {
        const { client } = github({
            "GET /issues/70/comments": [
                { user: { login: "drive-by", id: 66, type: "User" }, author_association: "NONE", body: "nice", created_at: "2026-12-14T00:00:00Z", html_url: "c1" },
                { user: null, body: null, created_at: "2026-12-14T01:00:00Z" },
            ],
            "GET /pulls/70/files": [{ filename: "a.ts", previous_filename: "old.ts", additions: 3, deletions: 1, status: "renamed" }],
            "GET /pulls/70": { state: "closed", merged: true, body: "why", changed_files: 1, additions: 3, deletions: 1, base: { sha: "ba5e000" }, head: { sha: "4ead000" } },
            // The base has moved on since the branch left it: what the branch changed is counted from where it left.
            "GET /compare/ba5e000...4ead000": { merge_base_commit: { sha: "f04c000" } },
        });
        expect(await client.read(GITHUB, "pull", 70)).toEqual({
            state: "merged",
            body: "why",
            comments: [
                { author: "drive-by", association: "NONE", body: "nice", createdAt: Date.parse("2026-12-14T00:00:00Z"), url: "c1", parameters: [{ name: "github.account", value: "66", what: "GitHub account", shown: "drive-by", size: "one" }] },
                { body: "", createdAt: Date.parse("2026-12-14T01:00:00Z") },
            ],
            diff: { files: 1, additions: 3, deletions: 1, changed: [{ path: "a.ts", additions: 3, deletions: 1, status: "renamed", was: "old.ts" }], from: "f04c000", to: "4ead000" },
        });
    });

    it("lists a pull request's files without their commits when GitHub will not compare them", async () => {
        const { client } = github({
            "GET /issues/70/comments": [],
            "GET /pulls/70/files": [{ filename: "a.ts", additions: 3, deletions: 1 }],
            "GET /pulls/70": { state: "open", base: { sha: "ba5e000" }, head: { sha: "4ead000" } },
        });
        expect((await client.read(GITHUB, "pull", 70)).diff).toEqual({ files: 1, additions: 3, deletions: 1, changed: [{ path: "a.ts", additions: 3, deletions: 1 }] });
    });

    it("reads a renamed file from where it was and to where it is, and asks for no side a file has not", async () => {
        const { client, asks } = github({ "GET /contents/src/old%20name.ts?ref=f04c000": "was\n", "GET /contents/src/a.ts?ref=4ead000": "is\n" });
        const span = { number: 70, from: "f04c000", to: "4ead000" };
        expect(await client.file(GITHUB, { ...span, path: "src/a.ts", was: "src/old name.ts", status: "renamed" })).toEqual({ before: "was\n", after: "is\n" });
        expect(await client.file(GITHUB, { ...span, path: "src/a.ts", status: "added" })).toEqual({ after: "is\n" });
        expect(asks()).toEqual(["GET /contents/src/old%20name.ts?ref=f04c000", "GET /contents/src/a.ts?ref=4ead000", "GET /contents/src/a.ts?ref=4ead000"]);
    });

    it("sends a file too big to ship twice as GitHub's own patch of it, and a binary one as no more than that", async () => {
        const lock = "x".repeat(600 * 1024);
        const { client } = github({
            "GET /contents/pnpm-lock.yaml": lock,
            "GET /contents/logo.png": new Response(new Uint8Array([137, 80, 0, 71])),
            "GET /pulls/70/files": [{ filename: "pnpm-lock.yaml", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" }],
        });
        const ask = { number: 70, from: "f04c000", to: "4ead000", status: "modified" };
        expect(await client.file(GITHUB, { ...ask, path: "pnpm-lock.yaml" })).toEqual({
            partial: { beforeBytes: lock.length, afterBytes: lock.length, patch: "@@ -1 +1 @@\n-a\n+b" },
        });
        expect(await client.file(GITHUB, { ...ask, path: "logo.png" })).toEqual({ binary: true });
    });

    it("closes with its comment said first and reopens, a pull request by its own path", async () => {
        const { client, calls } = github({ "POST /issues/": {}, "PATCH /": {} });
        await client.close(GITHUB, "pull", 70, "Superseded.");
        await client.reopen(GITHUB, "issue", 72);
        expect(calls.map(({ ask, body }) => [ask, body])).toEqual([
            ["POST /issues/70/comments", { body: "Superseded." }],
            ["PATCH /pulls/70", { state: "closed" }],
            ["PATCH /issues/72", { state: "open" }],
        ]);
    });

    it("merges the way the repository allows, held to the head the person saw; a refusal is answered in GitHub's words", async () => {
        const { client, calls } = github({ "PUT /pulls/71/merge": { sha: "m", merged: true, message: "merged" }, "GET ": { allow_merge_commit: false, allow_squash_merge: true } });
        expect(await client.merge(GITHUB, 71, { sha: "h" })).toEqual({ merged: true, sha: "m", message: "merged" });
        expect(calls.at(-1)?.body).toEqual({ merge_method: "squash", sha: "h" });
        const moved = github({ "PUT /pulls/71/merge": Response.json({ message: "Head branch was modified." }, { status: 409 }) });
        expect(await moved.client.merge(GITHUB, 71, { sha: "h", method: "merge" })).toEqual({ merged: false, message: "Head branch was modified." });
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
    const quiet = () => {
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
        const asked = async (project = GITHUB): Promise<{ readonly calls: readonly string[]; readonly listed: Awaited<ReturnType<ReturnType<typeof forgeItemsFor>["list"]>> }> => {
            const listed = await forgeItemsFor("github", fetchFn).list(project);
            return { calls: calls.splice(0), listed };
        };
        return { world, asked };
    };

    it("is asked only whether anything moved, and queried again the moment something did", async () => {
        const { world, asked } = quiet();
        expect((await asked()).calls).toEqual(["query"]);
        const first = await asked();
        expect(first.calls).toEqual(["list 200", "query"]);
        for (let round = 0; round < 5; round += 1) {
            expect(await asked()).toEqual({ calls: ["list 304"], listed: first.listed });
        }
        // Another account's token hears for itself.
        expect((await asked({ ...GITHUB, account: { ...GITHUB.account, token: "another" } })).calls).toEqual(["query"]);

        // A rename moves nothing else on the row: the list still names itself anew.
        world.issues = [{ number: 74, updated: "2026-12-15T12:28:15Z", title: "Renamed" }];
        const renamed = await asked();
        expect([renamed.calls, renamed.listed.issues[0]?.title]).toEqual([["list 200", "query"], "Renamed"]);
        world.issues = [...world.issues, { number: 75, updated: "2026-12-16T00:00:00Z", title: "Second" }];
        expect((await asked()).listed.issues).toHaveLength(2);
        expect((await asked()).calls).toEqual(["list 304"]);
    });

    it("is queried every time once a pull request opens in it, whose checks move without its row moving", async () => {
        const { world, asked } = quiet();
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
        const { world, asked } = quiet();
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
        const off = quiet();
        off.world.list = 410;
        await off.asked();
        expect((await off.asked()).calls).toEqual(["list 410", "query"]);
        expect((await off.asked()).calls).toEqual(["query"]);
        const refused = quiet();
        refused.world.list = 403;
        await refused.asked();
        expect((await refused.asked()).calls).toEqual(["list 403", "query"]);
        refused.world.list = 200;
        await refused.asked();
        expect((await refused.asked()).calls).toEqual(["list 304"]);
    });
});

// CI and the board share an account's limit, and the board once read every repository every five minutes however often the
// forge had said it was spent.
describe("an account whose limit is spent", () => {
    const lifts = Math.floor(Date.now() / 1000) + 3_600;
    const spent = (status: number) => Response.json({ message: "API rate limit exceeded" }, { status, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(lifts) } });

    it("is not asked again until it lifts, by the board or by CI, whichever heard it", async () => {
        const { client, fetchFn, asks } = github({ "GET ": spent(403) });
        const limited = { name: "CiRateLimited", until: lifts * 1000 };
        await expect(client.read(GITHUB, "issue", 74)).rejects.toMatchObject(limited);
        const again = [client.login(GITHUB.account), client.alerts?.(GITHUB), client.merge(GITHUB, 70, {}), forgeClientFor("github", fetchFn).listRuns(GITHUB, 5)];
        for (const refused of await Promise.allSettled(again)) {
            expect(refused).toMatchObject({ status: "rejected", reason: limited });
        }
        expect(asks()).toHaveLength(1);
        // Another account's limit is its own.
        await expect(client.login({ ...GITHUB.account, token: "another" })).rejects.toThrow("GitHub's own account");
        expect(asks()).toHaveLength(2);
    });

    // GitHub says a spent GraphQL limit as a 200 whose errors say so, and counts it apart from REST's.
    it("holds back github's query alone when the query's limit is the one spent, and REST alone when REST's is", async () => {
        const query = github({ "POST /graphql": spent(200), "GET /user": { login: "radarsu" } });
        for (let round = 0; round < 2; round += 1) {
            await expect(query.client.list(GITHUB)).rejects.toMatchObject({ name: "CiRateLimited", until: lifts * 1000 });
        }
        expect(await query.client.login(GITHUB.account)).toBe("radarsu");
        expect(query.asks()).toEqual(["POST /graphql", "GET /user"]);

        const none = { totalCount: 0, nodes: [] };
        const rest = github({ "POST /graphql": { data: { repository: { issues: none, pullRequests: none } } }, "GET ": spent(403) });
        for (let round = 0; round < 3; round += 1) {
            expect((await rest.client.list(GITHUB)).issues).toEqual([]);
        }
        expect(rest.asks().map((ask) => ask.split("?")[0])).toEqual(["POST /graphql", "GET /issues", "POST /graphql", "POST /graphql"]);
    });
});

describe("github's security alerts", () => {
    // an alert as GitHub answered on 2026-12-22, trimmed; the malware one is GitHub's documented shape.
    const scanned = (number: number, rule: object = { security_severity_level: "high" }) => ({
        number,
        html_url: `https://github.com/intentic/intentic/security/code-scanning/${number}`,
        rule: { id: "js/remote-property-injection", name: "js/remote-property-injection", description: "Remote property injection", severity: "warning", ...rule },
        most_recent_instance: { message: { text: "A property name to write to depends on a user-provided value.\nA property name to write to depends on a user-provided value." }, location: { path: "src/appsRoute.ts", start_line: 39 } },
    });
    const malware = {
        number: 160,
        html_url: "https://github.com/intentic/intentic/security/dependabot/160",
        dependency: { package: { ecosystem: "npm", name: "evil-pkg" }, manifest_path: "pnpm-lock.yaml" },
        security_advisory: { summary: "Malware in evil-pkg", classification: "malware" },
        security_vulnerability: { severity: "critical", vulnerable_version_range: ">= 0" },
    };

    const vulnerable = (number: number, more: object = {}) => ({
        number,
        html_url: `https://github.com/intentic/intentic/security/dependabot/${number}`,
        dependency: { package: { ecosystem: "npm", name: "tar" }, manifest_path: "pnpm-lock.yaml", scope: "development" },
        security_advisory: { summary: "tar can write outside its folder", classification: "general" },
        security_vulnerability: { severity: "high", vulnerable_version_range: "< 7.5.4", first_patched_version: { identifier: "7.5.4" } },
        ...more,
    });
    // GitHub's own words for a repository whose scanners are off, seen 2026-12-22.
    const dependabotOff = Response.json({ message: "Dependabot alerts are disabled for this repository." }, { status: 403 });
    const codeOff = Response.json({ message: "no analysis found" }, { status: 404 });

    it("reads the open alerts of each list, a rule with no security severity placed by its own", async () => {
        const { client } = github({
            "GET /dependabot/alerts?classification=malware&state=open": [malware],
            "GET /dependabot/alerts?classification=general&state=open": [
                vulnerable(161),
                vulnerable(162, { dependency: { package: { name: "zod" }, scope: "runtime" }, security_vulnerability: { severity: "medium", vulnerable_version_range: "< 4.0.1", first_patched_version: null } }),
            ],
            "GET /code-scanning/alerts?state=open": [scanned(1032), scanned(19, { security_severity_level: null, severity: "error" })],
        });
        expect((await client.alerts?.(GITHUB))?.alerts).toEqual([
            { kind: "malware", number: 160, rule: "evil-pkg", severity: "critical", message: "Malware in evil-pkg (affected: >= 0)", path: "pnpm-lock.yaml", url: malware.html_url },
            {
                kind: "dependabot",
                number: 161,
                rule: "tar",
                severity: "high",
                message: "tar can write outside its folder",
                path: "pnpm-lock.yaml",
                fixedIn: "7.5.4",
                dev: true,
                url: "https://github.com/intentic/intentic/security/dependabot/161",
            },
            { kind: "dependabot", number: 162, rule: "zod", severity: "medium", message: "tar can write outside its folder (affected: < 4.0.1)", url: "https://github.com/intentic/intentic/security/dependabot/162" },
            {
                kind: "code-scanning",
                number: 1032,
                rule: "js/remote-property-injection",
                title: "Remote property injection",
                severity: "high",
                message: "A property name to write to depends on a user-provided value.",
                path: "src/appsRoute.ts",
                line: 39,
                url: "https://github.com/intentic/intentic/security/code-scanning/1032",
            },
            expect.objectContaining({ number: 19, severity: "medium" }),
        ]);
    });

    // Scorecard's answers on 2026-12-30: its description only repeats the rule's name, and most name no file.
    it("names a Scorecard alert by what it found, without the score, the page pointer or the file that is none", async () => {
        const scorecard = (number: number, name: string, text: string, path = "no file associated with this alert") => ({
            number,
            html_url: `https://github.com/intentic/intentic/security/code-scanning/${number}`,
            rule: { id: `${name}ID`, name, description: name, severity: "error", security_severity_level: "high" },
            most_recent_instance: { message: { text: `${text}\nClick Remediation section below to solve this issue` }, location: { path, start_line: 1 } },
        });
        const { client } = github({
            "GET /dependabot/alerts": [],
            "GET /code-scanning/alerts": [
                scorecard(19, "Vulnerabilities", "score is 7: 3 existing vulnerabilities detected:\nWarn: Project is vulnerable to: https://osv.dev/RUSTSEC-2026-0740"),
                scorecard(20, "DependencyUpdateTool", "score is 0: no update tool detected -- score normalized to 0:\nWarn: none"),
                scorecard(21, "PinnedDependencies", "score is 7: npmCommand not pinned by hash", "Dockerfile"),
            ],
        });
        const alerts = (await client.alerts?.(GITHUB))?.alerts ?? [];
        expect(alerts.map(({ title, path, line }) => [title, path, line])).toEqual([
            ["3 existing vulnerabilities detected", undefined, undefined],
            ["No update tool detected", undefined, undefined],
            ["npmCommand not pinned by hash", "Dockerfile", 1],
        ]);
        expect(alerts[0]?.message).toBe("score is 7: 3 existing vulnerabilities detected: Warn: Project is vulnerable to: https://osv.dev/RUSTSEC-2026-0740");
    });

    it("reads on past a full page, so an alert already handed out is never taken for closed", async () => {
        // Dependabot refuses `page=`, so the next page is the one its `Link` header names, asked of the account's own API.
        const page = (first: number, next?: string) =>
            Response.json(
                Array.from({ length: 100 }, (_, index) => vulnerable(first + index)),
                next === undefined ? {} : { headers: { link: `<https://elsewhere.example/repositories/1/dependabot/alerts?classification=general&after=${next}>; rel="next", <https://api.github.com/x>; rel="first"` } },
            );
        const { client, asks } = github({
            "GET /dependabot/alerts?classification=malware": [],
            "GET /dependabot/alerts?classification=general&after=c2": page(101),
            "GET /dependabot/alerts?classification=general": page(1, "c2"),
            "GET /code-scanning/alerts": [],
        });
        expect((await client.alerts?.(GITHUB))?.alerts).toHaveLength(200);
        expect(asks()).toContain("GET /dependabot/alerts?classification=general&after=c2");
    });

    it("says which scanners are switched off, but only where the account may switch them on", async () => {
        const read = async (repository: object) =>
            await github({ "GET /dependabot/alerts": dependabotOff, "GET /code-scanning/alerts": codeOff, "GET ": repository }).client.alerts?.(GITHUB);
        expect(await read({ archived: false, permissions: { admin: true } })).toEqual({ alerts: [], off: ["malware", "dependabot", "code-scanning"] });
        expect(await read({ archived: false, permissions: { admin: false } })).toEqual({ alerts: [] });
        expect(await read({ archived: true, permissions: { admin: true } })).toEqual({ alerts: [] });
    });

    it("switches Dependabot's alerts on", async () => {
        const { client, asks } = github({ "PUT /vulnerability-alerts": new Response(null, { status: 204 }) });
        await client.alertsOn?.(GITHUB);
        expect(asks()).toEqual(["PUT /vulnerability-alerts"]);
    });

    it("takes a token that may not read them for GitHub's refusal, not for a scanner switched off", async () => {
        const barred = github({ "GET /dependabot/alerts": Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 }) });
        await expect(barred.client.alerts?.(GITHUB)).rejects.toThrow("Resource not accessible");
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
        const { client, asks } = gitlab({
            "GET /issues?": Response.json([{ ...request, iid: 3, title: "Broken", description: null }], { headers: { "x-next-page": "2" } }),
            "GET /merge_requests?": [request, { ...request, iid: 10, has_conflicts: true, detailed_merge_status: "requested_changes" }, { ...request, iid: 11, detailed_merge_status: "checking" }],
            "GET /merge_requests/9": { head_pipeline: { status: "failed" } },
            "GET /merge_requests/10": { head_pipeline: { status: "running" } },
            "GET /merge_requests/11": { head_pipeline: null },
            "GET /members/all?": [{ id: 41, access_level: 40 }],
        });
        const listed = await client.list(GITLAB);
        expect(asks()[0]).toBe("GET /issues?state=opened&order_by=updated_at&sort=desc&per_page=100");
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
        expect(listed.pulls).toMatchObject([
            { number: 9, head: "feature/x", base: "main", headSha: "abc", mergeable: "mergeable", review: "required", reviewers: ["owner"], checks: "failure" },
            { number: 10, mergeable: "conflicting", review: "changes-requested", checks: "pending" },
            { number: 11, mergeable: "unknown", review: "none", checks: "none" },
        ]);
        expect(listed.truncated).toBe(true);
    });

    it("reads a merge request whole, its system notes left out and its diff counted", async () => {
        const { client } = gitlab({
            "GET /merge_requests/9/notes": [
                { id: 1, body: "assigned to @owner", author: { username: "dev" }, created_at: "2026-12-10T00:00:00Z", system: true },
                { id: 2, body: "Looks good", author: { username: "owner", id: 41 }, created_at: "2026-12-10T01:00:00Z", system: false },
            ],
            "GET /merge_requests/9/diffs": [{ new_path: "a.ts", new_file: true, diff: "--- a\n+++ b\n@@ -1 +1,2 @@\n-x\n+one\n+two\n" }],
            "GET /merge_requests/9": { ...request, state: "opened", diff_refs: { base_sha: "f04c000", head_sha: "4ead000", start_sha: "ba5e000" } },
            "GET /members/all?": [
                { id: 41, access_level: 40 },
                { id: 40, access_level: 20 },
            ],
        });
        expect(await client.read(GITLAB, "pull", 9)).toEqual({
            state: "open",
            body: "desc",
            comments: [
                {
                    author: "owner",
                    body: "Looks good",
                    createdAt: Date.parse("2026-12-10T01:00:00Z"),
                    url: `${request.web_url}#note_2`,
                    parameters: [{ name: "gitlab.account", value: "41", what: "GitLab account", shown: "owner", size: "one", trusted: "writes to the repository" }],
                },
            ],
            diff: { files: 1, additions: 2, deletions: 1, changed: [{ path: "a.ts", additions: 2, deletions: 1, status: "added" }], from: "f04c000", to: "4ead000" },
        });
        const files = gitlab({ "GET /repository/files/src%2Fa.ts/raw?ref=f04c000": "was", "GET /repository/files/src%2Fa.ts/raw?ref=4ead000": "is" });
        expect(await files.client.file(GITLAB, { number: 9, path: "src/a.ts", from: "f04c000", to: "4ead000" })).toEqual({ before: "was", after: "is" });
    });

    it("closes with its comment said first and reopens, an issue and a merge request each by its own path", async () => {
        const { client, calls } = gitlab({ "POST /": {}, "PUT /": {} });
        await client.close(GITLAB, "issue", 3, "Fixed in abc.");
        await client.reopen(GITLAB, "pull", 9);
        expect(calls.map(({ ask, body }) => [ask, body])).toEqual([
            ["POST /issues/3/notes", { body: "Fixed in abc." }],
            ["PUT /issues/3", { state_event: "close" }],
            ["PUT /merge_requests/9", { state_event: "reopen" }],
        ]);
    });

    it("merges as the project squashes by default, and answers a refusal in GitLab's words", async () => {
        const { client, calls } = gitlab({ "PUT /merge_requests/9/merge": { state: "merged", merge_commit_sha: "m" }, "GET ": { squash_option: "default_on" } });
        expect(await client.merge(GITLAB, 9, { sha: "abc" })).toEqual({ merged: true, sha: "m" });
        expect(calls.at(-1)?.body).toEqual({ squash: true, sha: "abc" });
        const refused = gitlab({ "PUT /merge_requests/9/merge": Response.json({ message: "Branch cannot be merged" }, { status: 406 }) });
        expect(await refused.client.merge(GITLAB, 9, { method: "merge" })).toEqual({ merged: false, message: "Branch cannot be merged" });
    });
});
