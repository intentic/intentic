import type { ForgeChecks, ForgeComment, ForgeDiffStat, ForgeIssue, ForgeItemsResponse, ForgeMergeable, ForgeMergeResponse, ForgePull, ForgeReview } from "@intentic/sandbox-contract/schemas/forge";
import { forgeAccount, forgeForkOwner, forgeRepository, type InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { z } from "zod";
import { opt } from "../../opt.js";
import { type FetchFn, githubHeaders, json, posted } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { CiRefused, refusalOf, throwOn } from "../refusals.js";
import { fileDiff, fileSide } from "./file-sides.js";
import { githubAlerts, switchOnGithubAlerts } from "./github-alerts.js";
import { whileStill } from "./github-still.js";
import { type ForgeItemsClient, ITEMS_READ, type MergeAsk } from "./items-client.js";

// GITHUB'S ISSUES AND PULL REQUESTS: what is open in one GraphQL query (a pull request's checks, review and
// mergeability in the same answer, where REST takes a call a pull request), an item whole and every write through REST.
// The query asks nothing of teams: reading one needs `read:org`, and a token without it has GitHub refuse the whole
// query (INSUFFICIENT_SCOPES, as it did on 2026-12-15), so a team asked to review is left out.

const ms = (iso: string): number => Date.parse(iso);

// An account as GraphQL gives it (`databaseId`, the number REST calls `id`) and as REST does. An account of a kind without
// a number is known by its login alone, which is no identity to block.
const ActorSchema = z.object({ login: z.string(), kind: z.string().optional(), databaseId: z.number().nullable().optional() }).nullable();
const UserSchema = z.object({ login: z.string(), id: z.number().optional(), type: z.string().optional() }).nullable();
const NodesOf = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node.nullable()) });

const itemNode = {
    number: z.number(),
    title: z.string(),
    url: z.string(),
    body: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    author: ActorSchema,
    authorAssociation: z.string().nullable().optional(),
    labels: NodesOf(z.object({ name: z.string() })).nullable(),
    assignees: NodesOf(z.object({ login: z.string() })),
    comments: z.object({ totalCount: z.number() }),
};

const IssueNodeSchema = z.object(itemNode);

const PullNodeSchema = z.object({
    ...itemNode,
    isDraft: z.boolean(),
    isCrossRepository: z.boolean().optional(),
    headRepositoryOwner: ActorSchema.optional(),
    headRefName: z.string(),
    headRefOid: z.string(),
    baseRefName: z.string(),
    mergeable: z.string(),
    mergeStateStatus: z.string().nullable().optional(),
    reviewDecision: z.string().nullable(),
    reviewRequests: NodesOf(z.object({ requestedReviewer: z.object({ login: z.string().optional() }).nullable() })).nullable(),
    commits: NodesOf(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }) })),
});

const ConnectionOf = <T extends z.ZodType>(node: T) => z.object({ totalCount: z.number(), nodes: z.array(node.nullable()) });

const ItemsAnswerSchema = z.object({
    data: z
        .object({
            repository: z.object({ issues: ConnectionOf(IssueNodeSchema), pullRequests: ConnectionOf(PullNodeSchema) }).nullable(),
        })
        .nullable()
        .optional(),
    errors: z.array(z.object({ message: z.string(), type: z.string().optional() })).optional(),
});

const ACCOUNT_FIELDS = `login kind:__typename ... on User{databaseId} ... on Organization{databaseId}`;
const ITEM_FIELDS = `number title url body createdAt updatedAt author{${ACCOUNT_FIELDS} ... on Bot{databaseId} ... on Mannequin{databaseId}} authorAssociation labels(first:20){nodes{name}} assignees(first:10){nodes{login}} comments{totalCount}`;
const ITEMS_QUERY = `query($owner:String!,$name:String!,$first:Int!){repository(owner:$owner,name:$name){
issues(states:OPEN,first:$first,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{${ITEM_FIELDS}}}
pullRequests(states:OPEN,first:$first,orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{${ITEM_FIELDS} isDraft isCrossRepository headRepositoryOwner{${ACCOUNT_FIELDS}} headRefName headRefOid baseRefName mergeable mergeStateStatus reviewDecision reviewRequests(first:10){nodes{requestedReviewer{... on User{login} ... on Bot{login} ... on Mannequin{login}}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;

// Every check on the head commit, as GitHub's rollup says it: a failure or an error fails it, anything still expected
// or running holds it, and no check at all is none.
const githubChecks = (state: string | undefined): ForgeChecks => {
    switch (state) {
        case "SUCCESS":
            return "success";
        case "FAILURE":
        case "ERROR":
            return "failure";
        case "PENDING":
        case "EXPECTED":
            return "pending";
        default:
            return "none";
    }
};

const githubMergeable = (state: string): ForgeMergeable => (state === "MERGEABLE" ? "mergeable" : state === "CONFLICTING" ? "conflicting" : "unknown");

const githubReview = (decision: string | null): ForgeReview =>
    decision === "APPROVED" ? "approved" : decision === "CHANGES_REQUESTED" ? "changes-requested" : decision === "REVIEW_REQUIRED" ? "required" : "none";

// How GitHub says somebody may write to the repository, on whatever they wrote there. A member who keeps that private
// reads as a contributor, so a pull request on the repository's own branch says it too (writersOf).
const WRITES: ReadonlySet<string> = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
export const githubTrust = (kind: string | undefined, writes: boolean): string | undefined =>
    kind === "Bot" ? "an app installed on the repository" : writes ? "writes to the repository" : undefined;
export const githubWrites = (association: string | null | undefined): boolean => WRITES.has(association ?? "");

type Actor = z.infer<typeof ActorSchema>;
type Writers = ReadonlySet<number>;
const accountOf = (login: string, id: number | null | undefined, trusted: string | undefined): InputParameter[] =>
    id === undefined || id === null ? [] : [forgeAccount("github", { id: String(id), shown: login, trusted })];

// Everybody the open items show writing to the repository.
const writersOf = (issues: readonly z.infer<typeof IssueNodeSchema>[], pulls: readonly z.infer<typeof PullNodeSchema>[]): Writers =>
    new Set(
        [...issues.filter((node) => githubWrites(node.authorAssociation)), ...pulls.filter((node) => githubWrites(node.authorAssociation) || node.isCrossRepository === false)].flatMap(
            ({ author }) => author?.databaseId ?? [],
        ),
    );

// What an issue came in as, and what a pull request's branch adds: whose fork it is on, which its author may not own.
const itemParameters = (project: string, author: Actor, writers: Writers, fork?: Actor): InputParameter[] => {
    const trustOf = (actor: NonNullable<Actor>): string | undefined => githubTrust(actor.kind, writers.has(actor.databaseId ?? -1));
    const owner = fork?.databaseId ?? undefined;
    const people = [
        ...(author === null ? [] : accountOf(author.login, author.databaseId, trustOf(author))),
        ...(fork === undefined || fork === null || owner === undefined ? [] : [forgeForkOwner("github", { id: String(owner), shown: fork.login, trusted: trustOf(fork) })]),
    ];
    return people.length === 0 ? [] : [...people, forgeRepository("github", project)];
};

const issueOf = (project: string, node: z.infer<typeof IssueNodeSchema>, writers: Writers): ForgeIssue => ({
    number: node.number,
    title: node.title,
    url: node.url,
    ...opt("author", node.author?.login),
    ...opt("bot", node.author?.kind === "Bot" ? true : undefined),
    ...opt("association", node.authorAssociation ?? undefined),
    labels: (node.labels?.nodes ?? []).flatMap((label) => (label === null ? [] : [label.name])),
    assignees: node.assignees.nodes.flatMap((assignee) => (assignee === null ? [] : [assignee.login])),
    createdAt: ms(node.createdAt),
    updatedAt: ms(node.updatedAt),
    comments: node.comments.totalCount,
    body: node.body ?? "",
    parameters: itemParameters(project, node.author, writers),
});

const pullOf = (project: string, node: z.infer<typeof PullNodeSchema>, writers: Writers): ForgePull => ({
    ...issueOf(project, node, writers),
    parameters: itemParameters(project, node.author, writers, node.isCrossRepository === true ? node.headRepositoryOwner : undefined),
    draft: node.isDraft,
    head: node.headRefName,
    base: node.baseRefName,
    headSha: node.headRefOid,
    mergeable: githubMergeable(node.mergeable),
    ...opt("mergeState", node.mergeStateStatus?.toLowerCase()),
    review: githubReview(node.reviewDecision),
    reviewers: (node.reviewRequests?.nodes ?? []).flatMap((request) => {
        const login = request?.requestedReviewer?.login;
        return login === undefined ? [] : [login];
    }),
    checks: githubChecks(node.commits.nodes.at(-1)?.commit.statusCheckRollup?.state),
});

// ---- REST: an item whole, and the writes -------------------------------------------------------------------------------

const CommentSchema = z.object({
    user: UserSchema,
    author_association: z.string().optional(),
    body: z.string().nullable().optional(),
    created_at: z.string(),
    html_url: z.string().optional(),
});
const IssueSchema = z.object({ state: z.string(), body: z.string().nullable().optional() });
const PullSchema = z.object({ state: z.string(), merged: z.boolean().optional(), body: z.string().nullable().optional(), changed_files: z.number().optional(), additions: z.number().optional(), deletions: z.number().optional(), base: z.object({ sha: z.string() }).optional(), head: z.object({ sha: z.string() }).optional() });
const FileSchema = z.object({ filename: z.string(), previous_filename: z.string().optional(), additions: z.number(), deletions: z.number(), status: z.string().optional(), patch: z.string().optional() });
const ComparisonSchema = z.object({ merge_base_commit: z.object({ sha: z.string() }) });
const RepositorySchema = z.object({ allow_merge_commit: z.boolean().optional(), allow_squash_merge: z.boolean().optional(), allow_rebase_merge: z.boolean().optional() });
const MergeAnswerSchema = z.object({ sha: z.string().optional(), merged: z.boolean().optional(), message: z.string().optional() });

const commentOf = (comment: z.infer<typeof CommentSchema>): ForgeComment => ({
    ...opt("author", comment.user?.login),
    ...opt("association", comment.author_association),
    body: comment.body ?? "",
    createdAt: ms(comment.created_at),
    ...opt("url", comment.html_url),
    ...(comment.user === null ? {} : { parameters: accountOf(comment.user.login, comment.user.id, githubTrust(comment.user.type, githubWrites(comment.author_association))) }),
});

// The first way of merging the repository allows, in the order GitHub's own button offers them; a token that may not
// read the repository's settings is not told them, and gets GitHub's default.
const githubMergeMethod = (settings: z.infer<typeof RepositorySchema>): "merge" | "squash" | "rebase" =>
    settings.allow_merge_commit !== false ? "merge" : settings.allow_squash_merge !== false ? "squash" : settings.allow_rebase_merge !== false ? "rebase" : "merge";

// GitHub's word on a merge it refused: 405 not mergeable, 409 the head moved, 422 a request it cannot do.
const MERGE_REFUSALS: ReadonlySet<number> = new Set([405, 409, 422]);

export const githubItems = (fetchFn: FetchFn): ForgeItemsClient => {
    const rest = (project: ForgeProject, path: string): string => `${project.account.apiBase}/repos/${project.project}${path}`;
    const get = async <T extends z.ZodType>(project: ForgeProject, path: string, schema: T, what: string): Promise<z.infer<T>> =>
        schema.parse(await json<unknown>(await fetchFn(rest(project, path), { headers: githubHeaders(project.account.token) }), what));
    const send = async (project: ForgeProject, method: "POST" | "PATCH", path: string, body: Record<string, string>, what: string): Promise<void> => {
        await throwOn(await fetchFn(rest(project, path), { ...posted(githubHeaders(project.account.token), body), method }), what);
    };
    const filesOf = (project: ForgeProject, number: number) => get(project, `/pulls/${number}/files?per_page=${ITEMS_READ}`, z.array(FileSchema), "GitHub's changed files");
    // The two commits a pull request's changes run between: where its branch left the base, which moves on without it, and
    // its head. A second page of the comparison carries that commit without the changes themselves. A comparison GitHub
    // refuses (a base that is gone) leaves the list of files without their diffs, never the item unread.
    const spanOf = async (project: ForgeProject, { base, head }: z.infer<typeof PullSchema>): Promise<Pick<ForgeDiffStat, "from" | "to">> => {
        if (base === undefined || head === undefined) {
            return {};
        }
        try {
            const { merge_base_commit: left } = await get(project, `/compare/${base.sha}...${head.sha}?per_page=1&page=2`, ComparisonSchema, "GitHub's comparison");
            return { from: left.sha, to: head.sha };
        } catch (error) {
            if (error instanceof CiRefused) {
                return {};
            }
            throw error;
        }
    };
    const sideAt = async (project: ForgeProject, sha: string, path: string) =>
        fileSide(
            await fetchFn(rest(project, `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`), {
                headers: { ...githubHeaders(project.account.token), Accept: "application/vnd.github.raw+json" },
            }),
            "GitHub's copy of the file",
        );
    // What is open, in one query.
    const queried = async (project: ForgeProject): Promise<ForgeItemsResponse> => {
        const [owner = "", name = ""] = project.project.split("/");
        const what = "GitHub's open issues and pull requests";
        const response = await throwOn(
            await fetchFn(`${project.account.apiBase}/graphql`, posted(githubHeaders(project.account.token), { query: ITEMS_QUERY, variables: { owner, name, first: ITEMS_READ } })),
            what,
        );
        const answer = ItemsAnswerSchema.parse(await response.json());
        const repository = answer.data?.repository;
        if (repository === undefined || repository === null) {
            throw refusalOf(response, what, (answer.errors ?? []).map((error) => error.message).join("; ") || "no such repository");
        }
        const issueNodes = repository.issues.nodes.filter((node) => node !== null);
        const pullNodes = repository.pullRequests.nodes.filter((node) => node !== null);
        const writers = writersOf(issueNodes, pullNodes);
        const issues = issueNodes.map((node) => issueOf(project.project, node, writers));
        const pulls = pullNodes.map((node) => pullOf(project.project, node, writers));
        return { issues, pulls, truncated: repository.issues.totalCount > issues.length || repository.pullRequests.totalCount > pulls.length };
    };

    return {
        login: async (account) => {
            const answer = await json<unknown>(await fetchFn(`${account.apiBase}/user`, { headers: githubHeaders(account.token) }), "GitHub's own account");
            return z.object({ login: z.string() }).parse(answer).login;
        },
        list: (project) => whileStill(fetchFn, project, () => queried(project)),
        read: async (project, kind, number) => {
            const comments = (await get(project, `/issues/${number}/comments?per_page=${ITEMS_READ}`, z.array(CommentSchema), "GitHub's comments")).map(commentOf);
            if (kind === "issue") {
                const issue = await get(project, `/issues/${number}`, IssueSchema, "GitHub's issue");
                return { state: issue.state === "open" ? "open" : "closed", body: issue.body ?? "", comments };
            }
            const [pull, files] = await Promise.all([get(project, `/pulls/${number}`, PullSchema, "GitHub's pull request"), filesOf(project, number)]);
            const diff: ForgeDiffStat = {
                files: pull.changed_files ?? files.length,
                additions: pull.additions ?? files.reduce((sum, file) => sum + file.additions, 0),
                deletions: pull.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0),
                changed: files.map((file) => ({ path: file.filename, additions: file.additions, deletions: file.deletions, ...opt("status", file.status), ...opt("was", file.previous_filename) })),
                ...(await spanOf(project, pull)),
            };
            return { state: pull.merged === true ? "merged" : pull.state === "open" ? "open" : "closed", body: pull.body ?? "", comments, diff };
        },
        file: async (project, { number, path, was, status, from, to }) => {
            const [before, after] = await Promise.all([
                status === "added" ? undefined : sideAt(project, from, was ?? path),
                status === "removed" ? undefined : sideAt(project, to, path),
            ]);
            return fileDiff(before, after, async () => (await filesOf(project, number)).find((file) => file.filename === path)?.patch);
        },
        alerts: (project) => githubAlerts(fetchFn, project),
        alertsOn: (project) => switchOnGithubAlerts(fetchFn, project),
        comment: (project, _kind, number, body) => send(project, "POST", `/issues/${number}/comments`, { body }, "GitHub refused the comment"),
        close: async (project, kind, number, comment) => {
            if (comment !== undefined) {
                await send(project, "POST", `/issues/${number}/comments`, { body: comment }, "GitHub refused the comment");
            }
            await send(project, "PATCH", `/${kind === "issue" ? "issues" : "pulls"}/${number}`, { state: "closed" }, "GitHub refused to close it");
        },
        reopen: (project, kind, number) => send(project, "PATCH", `/${kind === "issue" ? "issues" : "pulls"}/${number}`, { state: "open" }, "GitHub refused to reopen it"),
        merge: async (project, number, ask: MergeAsk): Promise<ForgeMergeResponse> => {
            const method = ask.method ?? githubMergeMethod(await get(project, "", RepositorySchema, "GitHub's repository settings"));
            const response = await fetchFn(rest(project, `/pulls/${number}/merge`), {
                ...posted(githubHeaders(project.account.token), { merge_method: method, ...opt("sha", ask.sha) }),
                method: "PUT",
            });
            if (MERGE_REFUSALS.has(response.status)) {
                // a refusal whose body cannot be read is still a refusal, said by its status.
                const said = MergeAnswerSchema.safeParse(await response.json().catch(() => ({})));
                return { merged: false, message: (said.success ? said.data.message : undefined) ?? `GitHub would not merge it (${response.status}).` };
            }
            const merged = MergeAnswerSchema.parse(await json<unknown>(response, "GitHub refused the merge"));
            return { merged: merged.merged !== false, ...opt("sha", merged.sha), ...opt("message", merged.message) };
        },
    };
};
