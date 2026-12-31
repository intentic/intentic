import type { ForgeChecks, ForgeComment, ForgeIssue, ForgeMergeable, ForgeMergeResponse, ForgePull, ForgeReview } from "@intentic/sandbox-contract/schemas/forge";
import { forgeAccount, forgeRepository, gitlabFork, type InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { z } from "zod";
import { opt } from "../../opt.js";
import { type FetchFn, gitlabHeaders, json, posted } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { throwOn } from "../refusals.js";
import { fileDiff, fileSide } from "./file-sides.js";
import { type ForgeItemsClient, ITEMS_READ, type MergeAsk } from "./items-client.js";

// GITLAB'S ISSUES AND MERGE REQUESTS through REST: the open lists, then each open merge request once more for its head
// pipeline, which the list leaves out. GitLab numbers issues and merge requests apart (`#iid`, `!iid`), so every call
// names which one it means. A system note (assigned, labelled, mentioned in a commit) is the forge's own word, not a
// comment, and is left out.

const ms = (iso: string): number => Date.parse(iso);

const UserSchema = z.object({ username: z.string(), id: z.number().optional() }).nullable().optional();

const itemFields = {
    iid: z.number(),
    title: z.string(),
    web_url: z.string(),
    description: z.string().nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
    author: UserSchema,
    labels: z.array(z.string()).optional(),
    assignees: z.array(z.object({ username: z.string() })).nullable().optional(),
    user_notes_count: z.number().optional(),
};
const IssueSchema = z.object(itemFields);
const MergeRequestSchema = z.object({
    ...itemFields,
    draft: z.boolean().optional(),
    work_in_progress: z.boolean().optional(),
    source_branch: z.string(),
    target_branch: z.string(),
    source_project_id: z.number().nullable().optional(),
    target_project_id: z.number().optional(),
    sha: z.string().nullable().optional(),
    has_conflicts: z.boolean().optional(),
    merge_status: z.string().optional(),
    detailed_merge_status: z.string().optional(),
    reviewers: z.array(z.object({ username: z.string() })).nullable().optional(),
});
const MergeRequestDetailSchema = z.object({
    head_pipeline: z.object({ status: z.string() }).nullable().optional(),
    state: z.string().optional(),
    description: z.string().nullable().optional(),
});
const NoteSchema = z.object({ body: z.string(), author: UserSchema, created_at: z.string(), system: z.boolean().optional(), id: z.number().optional() });
const RefsSchema = z.object({ base_sha: z.string().nullable(), head_sha: z.string().nullable() });
const DiffSchema = z.object({ new_path: z.string(), old_path: z.string().optional(), diff: z.string().optional(), new_file: z.boolean().optional(), deleted_file: z.boolean().optional(), renamed_file: z.boolean().optional() });
const ProjectSchema = z.object({ squash_option: z.string().optional() });
const MergedSchema = z.object({ state: z.string().optional(), merge_commit_sha: z.string().nullable().optional(), squash_commit_sha: z.string().nullable().optional() });
// GitLab says a refusal as one sentence, a list of them, or a field's list; only the first two are words to show.
const RefusalSchema = z.object({
    message: z
        .union([z.string(), z.array(z.string()).transform((words) => words.join("; ")), z.record(z.string(), z.unknown()).transform(() => undefined)])
        .optional(),
});

// A pipeline's status as one word for the checks: still going holds it, a manual or skipped one says nothing.
const gitlabChecks = (status: string | undefined): ForgeChecks => {
    switch (status) {
        case "success":
            return "success";
        case "failed":
            return "failure";
        case "created":
        case "waiting_for_resource":
        case "preparing":
        case "pending":
        case "running":
        case "scheduled":
            return "pending";
        default:
            return "none";
    }
};

// GitLab's detailed merge status, read for what stands in the way: its own checks still running say nothing yet.
const STILL_CHECKING: ReadonlySet<string> = new Set(["checking", "unchecked", "preparing", "approvals_syncing"]);
const gitlabMergeable = (request: Pick<z.infer<typeof MergeRequestSchema>, "has_conflicts" | "detailed_merge_status" | "merge_status">): ForgeMergeable => {
    if (request.has_conflicts === true || request.detailed_merge_status === "conflict" || request.merge_status === "cannot_be_merged") {
        return "conflicting";
    }
    const status = request.detailed_merge_status ?? request.merge_status ?? "";
    return STILL_CHECKING.has(status) ? "unknown" : "mergeable";
};
const gitlabReview = (detailed: string | undefined): ForgeReview =>
    detailed === "not_approved" ? "required" : detailed === "requested_changes" ? "changes-requested" : "none";

// The accounts that may write to a project, by number: GitLab says nothing of that beside what somebody wrote.
type Writers = ReadonlySet<number>;
const MemberSchema = z.object({ id: z.number(), access_level: z.number() });
// GitLab's Developer, the first level that may push.
const WRITES_FROM = 30;
// How long a project's members are believed.
const WRITERS_KEPT_MS = 10 * 60_000;

interface MembersRead {
    readonly at: number;
    readonly writers: Promise<Writers>;
}
// Kept past one client, which lives for one read of the board.
const membersRead = new WeakMap<FetchFn, Map<string, MembersRead>>();

const accountOf = (user: z.infer<typeof UserSchema>, writers: Writers): InputParameter[] =>
    user?.id === undefined
        ? []
        : [forgeAccount("gitlab", { id: String(user.id), shown: user.username, ...opt("trusted", writers.has(user.id) ? "writes to the repository" : undefined) })];

// What an issue came in as, and what a merge request adds: the fork its branch is on.
const itemParameters = (project: string, author: z.infer<typeof UserSchema>, writers: Writers, fork?: number): InputParameter[] => {
    const from = [...accountOf(author, writers), ...(fork === undefined ? [] : [gitlabFork(fork)])];
    return from.length === 0 ? [] : [...from, forgeRepository("gitlab", project)];
};

const issueOf = (project: string, item: z.infer<typeof IssueSchema>, writers: Writers): ForgeIssue => ({
    number: item.iid,
    title: item.title,
    url: item.web_url,
    ...opt("author", item.author?.username),
    labels: item.labels ?? [],
    assignees: (item.assignees ?? []).map((assignee) => assignee.username),
    createdAt: ms(item.created_at),
    updatedAt: ms(item.updated_at),
    comments: item.user_notes_count ?? 0,
    body: item.description ?? "",
    parameters: itemParameters(project, item.author, writers),
});

const forkOf = ({ source_project_id: from, target_project_id: into }: z.infer<typeof MergeRequestSchema>): number | undefined =>
    from === undefined || from === null || from === into ? undefined : from;

const pullOf = (project: string, request: z.infer<typeof MergeRequestSchema>, pipeline: string | undefined, writers: Writers): ForgePull => ({
    ...issueOf(project, request, writers),
    parameters: itemParameters(project, request.author, writers, forkOf(request)),
    draft: request.draft === true || request.work_in_progress === true,
    head: request.source_branch,
    base: request.target_branch,
    headSha: request.sha ?? "",
    mergeable: gitlabMergeable(request),
    ...opt("mergeState", request.detailed_merge_status),
    review: gitlabReview(request.detailed_merge_status),
    reviewers: (request.reviewers ?? []).map((reviewer) => reviewer.username),
    checks: gitlabChecks(pipeline),
});

const noteOf = (note: z.infer<typeof NoteSchema>, page: string, writers: Writers): ForgeComment => ({
    ...opt("author", note.author?.username),
    body: note.body,
    createdAt: ms(note.created_at),
    ...opt("url", note.id === undefined ? undefined : `${page}#note_${note.id}`),
    parameters: accountOf(note.author, writers),
});

interface LineCounts {
    readonly additions: number;
    readonly deletions: number;
}

// A unified diff's own count of lines added and removed, its headers left out.
const diffCounts = (diff: string): LineCounts => {
    let additions = 0;
    let deletions = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++")) {
            additions += 1;
        } else if (line.startsWith("-") && !line.startsWith("---")) {
            deletions += 1;
        }
    }
    return { additions, deletions };
};

const fileStatus = (file: z.infer<typeof DiffSchema>): string => (file.new_file === true ? "added" : file.deleted_file === true ? "removed" : file.renamed_file === true ? "renamed" : "modified");

// The words of a refusal, whichever shape GitLab gave them, or its status where it gave none.
const refusalWords = (refusal: z.infer<typeof RefusalSchema> | undefined, status: number): string => refusal?.message ?? `GitLab would not merge it (${status}).`;

// GitLab's word on a merge it refused: 405 not mergeable now, 406 a branch that cannot be merged, 409 the head moved,
// 422 a request it cannot do.
const MERGE_REFUSALS: ReadonlySet<number> = new Set([401, 405, 406, 409, 422]);

// The open merge requests read once more each for their head pipeline, most recently moved first, at most this many.
const PIPELINES_READ = 30;

// How this client asks one account's GitLab.
const gitlabCalls = (fetchFn: FetchFn) => {
    const api = (project: ForgeProject, path: string): string => `${project.account.apiBase}/projects/${encodeURIComponent(project.project)}${path}`;
    const fetched = (project: ForgeProject, path: string): Promise<Response> => fetchFn(api(project, path), { headers: gitlabHeaders(project.account.token) });
    const get = async <T extends z.ZodType>(project: ForgeProject, path: string, schema: T, what: string): Promise<z.infer<T>> => schema.parse(await json<unknown>(await fetched(project, path), what));
    // A list and whether the forge holds more than this page of it.
    const page = async <T extends z.ZodType>(project: ForgeProject, path: string, schema: T, what: string): Promise<{ readonly items: z.infer<T>[]; readonly more: boolean }> => {
        const response = await throwOn(await fetched(project, path), what);
        const next = response.headers.get("x-next-page") ?? "";
        return { items: z.array(schema).parse(await response.json()), more: next !== "" };
    };
    const send = async (project: ForgeProject, method: "POST" | "PUT", path: string, body: Record<string, string | boolean>, what: string): Promise<void> => {
        await throwOn(await fetchFn(api(project, path), { ...posted(gitlabHeaders(project.account.token), body), method }), what);
    };
    return { api, fetched, get, page, send };
};

// Who may write to a project. A token GitLab does not tell leaves the board without that word, never without its items.
const writersReader = (fetchFn: FetchFn, get: ReturnType<typeof gitlabCalls>["get"]): ((project: ForgeProject) => Promise<Writers>) => {
    const projects = membersRead.get(fetchFn) ?? new Map<string, MembersRead>();
    membersRead.set(fetchFn, projects);
    return (project) => {
        const key = `${project.account.apiBase}\n${project.project}`;
        const known = projects.get(key);
        if (known !== undefined && known.at > Date.now() - WRITERS_KEPT_MS) {
            return known.writers;
        }
        const writers = get(project, `/members/all?per_page=${ITEMS_READ}`, z.array(MemberSchema), "GitLab's project members").then(
            (members): Writers => new Set(members.filter(({ access_level: level }) => level >= WRITES_FROM).map(({ id }) => id)),
            (): Writers => new Set(),
        );
        projects.set(key, { at: Date.now(), writers });
        return writers;
    };
};

export const gitlabItems = (fetchFn: FetchFn): ForgeItemsClient => {
    const { api, fetched, get, page, send } = gitlabCalls(fetchFn);
    const kindPath = (kind: "issue" | "pull", number: number): string => `/${kind === "issue" ? "issues" : "merge_requests"}/${number}`;
    const writersOf = writersReader(fetchFn, get);
    const notes = async (project: ForgeProject, kind: "issue" | "pull", number: number, web: string): Promise<ForgeComment[]> => {
        const [read, writers] = await Promise.all([
            get(project, `${kindPath(kind, number)}/notes?sort=asc&order_by=created_at&per_page=${ITEMS_READ}`, z.array(NoteSchema), "GitLab's notes"),
            writersOf(project),
        ]);
        return read.filter((note) => note.system !== true).map((note) => noteOf(note, web, writers));
    };
    const filesOf = (project: ForgeProject, number: number) => get(project, `${kindPath("pull", number)}/diffs?per_page=${ITEMS_READ}`, z.array(DiffSchema), "GitLab's changed files");
    const sideAt = async (project: ForgeProject, sha: string, path: string) =>
        fileSide(await fetched(project, `/repository/files/${encodeURIComponent(path)}/raw?ref=${sha}`), "GitLab's copy of the file");
    const squashByDefault = async (project: ForgeProject): Promise<boolean> => {
        const { squash_option: option } = await get(project, "", ProjectSchema, "GitLab's project settings");
        return option === "always" || option === "default_on";
    };

    return {
        login: async (account) => {
            const answer = await json<unknown>(await fetchFn(`${account.apiBase}/user`, { headers: gitlabHeaders(account.token) }), "GitLab's own account");
            return z.object({ username: z.string() }).parse(answer).username;
        },
        list: async (project) => {
            const query = `state=opened&order_by=updated_at&sort=desc&per_page=${ITEMS_READ}`;
            const issues = await page(project, `/issues?${query}`, IssueSchema, "GitLab's open issues");
            const requests = await page(project, `/merge_requests?${query}`, MergeRequestSchema, "GitLab's open merge requests");
            const pipelines = await Promise.all(
                requests.items.map(async (request, index) =>
                    index >= PIPELINES_READ
                        ? undefined
                        : (await get(project, `/merge_requests/${request.iid}`, MergeRequestDetailSchema, "GitLab's merge request")).head_pipeline?.status,
                ),
            );
            const writers = await writersOf(project);
            return {
                issues: issues.items.map((item) => issueOf(project.project, item, writers)),
                pulls: requests.items.map((request, index) => pullOf(project.project, request, pipelines[index], writers)),
                truncated: issues.more || requests.more,
            };
        },
        read: async (project, kind, number) => {
            if (kind === "issue") {
                const issue = await get(project, kindPath(kind, number), IssueSchema.extend({ state: z.string() }), "GitLab's issue");
                return { state: issue.state === "opened" ? "open" : "closed", body: issue.description ?? "", comments: await notes(project, kind, number, issue.web_url) };
            }
            const request = await get(project, kindPath(kind, number), MergeRequestSchema.extend({ state: z.string(), diff_refs: RefsSchema.nullable().optional() }), "GitLab's merge request");
            const files = await filesOf(project, number);
            const changed = files.map((file) => ({
                path: file.new_path,
                ...diffCounts(file.diff ?? ""),
                status: fileStatus(file),
                ...opt("was", file.renamed_file === true ? file.old_path : undefined),
            }));
            return {
                state: request.state === "merged" ? "merged" : request.state === "opened" ? "open" : "closed",
                body: request.description ?? "",
                comments: await notes(project, kind, number, request.web_url),
                diff: {
                    files: changed.length,
                    additions: changed.reduce((sum, file) => sum + file.additions, 0),
                    deletions: changed.reduce((sum, file) => sum + file.deletions, 0),
                    changed,
                    ...opt("from", request.diff_refs?.base_sha ?? undefined),
                    ...opt("to", request.diff_refs?.head_sha ?? undefined),
                },
            };
        },
        file: async (project, { number, path, was, status, from, to }) => {
            const [before, after] = await Promise.all([
                status === "added" ? undefined : sideAt(project, from, was ?? path),
                status === "removed" ? undefined : sideAt(project, to, path),
            ]);
            return fileDiff(before, after, async () => (await filesOf(project, number)).find((file) => file.new_path === path)?.diff);
        },
        comment: (project, kind, number, body) => send(project, "POST", `${kindPath(kind, number)}/notes`, { body }, "GitLab refused the comment"),
        close: async (project, kind, number, comment) => {
            if (comment !== undefined) {
                await send(project, "POST", `${kindPath(kind, number)}/notes`, { body: comment }, "GitLab refused the comment");
            }
            await send(project, "PUT", kindPath(kind, number), { state_event: "close" }, "GitLab refused to close it");
        },
        reopen: (project, kind, number) => send(project, "PUT", kindPath(kind, number), { state_event: "reopen" }, "GitLab refused to reopen it"),
        merge: async (project, number, ask: MergeAsk): Promise<ForgeMergeResponse> => {
            const squash = ask.method === undefined ? await squashByDefault(project) : ask.method === "squash";
            const response = await fetchFn(api(project, `/merge_requests/${number}/merge`), {
                ...posted(gitlabHeaders(project.account.token), { squash, ...opt("sha", ask.sha) }),
                method: "PUT",
            });
            if (MERGE_REFUSALS.has(response.status)) {
                // a refusal whose body cannot be read is still a refusal, said by its status.
                const said = RefusalSchema.safeParse(await response.json().catch(() => ({})));
                return { merged: false, message: refusalWords(said.success ? said.data : undefined, response.status) };
            }
            const merged = MergedSchema.parse(await json<unknown>(response, "GitLab refused the merge"));
            return { merged: merged.state === "merged", ...opt("sha", merged.merge_commit_sha ?? merged.squash_commit_sha ?? undefined) };
        },
    };
};
