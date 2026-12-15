import type { GitHost } from "../../capabilities/cli/git-access.js";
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
                        author: { login: "radarsu" },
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

    it("says why when GitHub answers the query with errors and no repository", async () => {
        const refused = { data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] };
        await expect(forgeItemsFor("github", scriptedFetch([["POST /graphql", { body: refused }]], [])).list(githubProject)).rejects.toThrow("Could not resolve to a Repository");
    });

    it("reads a pull request whole: its comments, its state and what it changes", async () => {
        const fetchFn = scriptedFetch(
            [
                ["GET /issues/70/comments", { body: [{ user: { login: "drive-by" }, author_association: "NONE", body: "nice", created_at: "2026-12-14T00:00:00Z", html_url: "c1" }, { user: null, body: null, created_at: "2026-12-14T01:00:00Z" }] }],
                ["GET /pulls/70/files", { body: [{ filename: "a.ts", additions: 3, deletions: 1, status: "modified" }] }],
                ["GET /pulls/70", { body: { state: "closed", merged: true, body: "why", changed_files: 1, additions: 3, deletions: 1 } }],
            ],
            [],
        );
        expect(await forgeItemsFor("github", fetchFn).read(githubProject, "pull", 70)).toEqual({
            state: "merged",
            body: "why",
            comments: [
                { author: "drive-by", association: "NONE", body: "nice", createdAt: Date.parse("2026-12-14T00:00:00Z"), url: "c1" },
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

describe("gitlab", () => {
    const request = {
        iid: 9,
        title: "Add a thing",
        web_url: "https://gitlab.example.com/group/app/-/merge_requests/9",
        description: "desc",
        created_at: "2026-12-10T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
        author: { username: "dev" },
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
            },
        ]);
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
                            { id: 2, body: "Looks good", author: { username: "owner" }, created_at: "2026-12-10T01:00:00Z", system: false },
                        ],
                    },
                ],
                ["GET /merge_requests/9/diffs", { body: [{ new_path: "a.ts", new_file: true, diff: "@@ -0,0 +1,2 @@\n+one\n+two\n" }] }],
                ["GET /merge_requests/9", { body: { ...request, state: "opened" } }],
            ],
            [],
        );
        expect(await forgeItemsFor("gitlab", fetchFn).read(gitlabProject, "pull", 9)).toEqual({
            state: "open",
            body: "desc",
            comments: [{ author: "owner", body: "Looks good", createdAt: Date.parse("2026-12-10T01:00:00Z"), url: `${request.web_url}#note_2` }],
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
