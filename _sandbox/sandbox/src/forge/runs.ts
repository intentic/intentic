import { forgeAccount, forgeForkOwner, forgeRepository, type InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { isPipelineInFlight, type PipelineRun, type PipelineStatus } from "@intentic/sandbox-contract/schemas/ci";
import { opt } from "../opt.js";
import type { ForgeProject } from "./projects.js";

export const epoch = (iso: string | undefined | null): number => {
    const parsed = iso === undefined || iso === null ? Number.NaN : Date.parse(iso);
    return Number.isNaN(parsed) ? 0 : parsed;
};

// How long a run or job took: the span between its timestamps once it is over, before which it is elapsed-so-far or queue
// wait.
export const spanned = (status: PipelineStatus, from: number, to: number): number | undefined =>
    isPipelineInFlight(status) || to <= from ? undefined : Math.round((to - from) / 1000);

// A field the forge gave a name to: an empty one is left out as an absent one is.
const named = <K extends string>(key: K, value: string | null | undefined) => opt(key, value === "" || value === null ? undefined : value);

// ---- github: Actions workflow runs ----

// Pre-run states (accepted, not yet executing); an unrecognized non-terminal status reads as running.
const GITHUB_QUEUED = new Set(["queued", "waiting", "requested", "pending"]);

// A completed run's conclusion maps to the three terminal buckets; anything meaning "did not pass" (failure, timed_out,
// startup_failure, action_required) reads as failed.
export const githubStatus = (status: string, conclusion: string | null | undefined): PipelineStatus => {
    if (status !== "completed") {
        return GITHUB_QUEUED.has(status) ? "queued" : "running";
    }
    switch (conclusion) {
        case "success":
            return "success";
        case "cancelled":
            return "canceled";
        case "skipped":
        case "neutral":
        case "stale":
            return "skipped";
        default:
            return "failed";
    }
};

export interface GithubRun {
    readonly id: number;
    readonly display_title?: string;
    readonly head_branch: string | null;
    readonly head_sha: string;
    readonly status: string;
    readonly conclusion: string | null;
    readonly html_url: string;
    readonly created_at: string;
    readonly run_started_at?: string;
    readonly updated_at: string;
    // Who set the run off; present on the runs list and the webhook, so the avatar costs no extra call.
    readonly actor?: { readonly id?: number; readonly login?: string; readonly avatar_url?: string } | null;
    // push | pull_request | schedule | workflow_dispatch | …
    readonly event?: string;
    // The workflow's name, which its jobs' webhooks name too (`workflow_name`).
    readonly name?: string;
    // The repository the commit is in: another one than the project's is a fork's pull request, and null is a fork
    // deleted since.
    readonly head_repository?: { readonly full_name?: string; readonly owner?: { readonly id?: number; readonly login?: string } | null } | null;
}

// Whether a run's commit came from another repository than the project's own (a fork's pull request). A head
// repository GitHub no longer names is one that was deleted, which only a fork is; a run that names none says nothing.
const fromFork = (project: Pick<ForgeProject, "project">, run: GithubRun): boolean => {
    if (run.head_repository === undefined) {
        return false;
    }
    const head = run.head_repository?.full_name;
    return head === undefined || head.toLowerCase() !== project.project.toLowerCase();
};

// What sets a run off only for whoever may write to the repository, when its commit is the repository's own: an issue, a
// comment or a fork sets off workflows for anybody.
const WRITERS_EVENTS: ReadonlySet<string> = new Set(["push", "pull_request", "workflow_dispatch", "repository_dispatch", "schedule", "merge_group", "release", "create", "delete"]);
const RAN_ITSELF = "ran it on the repository's own code";

// Who set the run off and whose fork its commit is in, for the sandbox's blocks (blocks/). What GitHub did not name is
// left out.
const githubRunParameters = (project: Pick<ForgeProject, "project">, run: GithubRun, fork: boolean): InputParameter[] => {
    const owner = fork ? run.head_repository?.owner : undefined;
    const trusted = !fork && WRITERS_EVENTS.has(run.event ?? "") ? RAN_ITSELF : undefined;
    return [
        ...(run.actor?.id === undefined ? [] : [forgeAccount("github", { id: String(run.actor.id), shown: run.actor.login, trusted })]),
        ...(owner?.id === undefined ? [] : [forgeForkOwner("github", { id: String(owner.id), shown: owner.login })]),
        forgeRepository("github", project.project),
    ];
};

// One workflow_run object -> the normalized run; shared by the list call and the webhook receiver (same object under
// `workflow_run`).
export const githubRun = (project: Pick<ForgeProject, "repo" | "project">, run: GithubRun): PipelineRun => {
    const status = githubStatus(run.status, run.conclusion);
    const started = epoch(run.run_started_at ?? run.created_at);
    const ended = epoch(run.updated_at);
    const fork = fromFork(project, run);
    return {
        repo: project.repo,
        host: "github",
        project: project.project,
        runId: run.id,
        ...named("title", run.display_title),
        ...named("authorName", run.actor?.login),
        ...named("authorAvatarUrl", run.actor?.avatar_url),
        ...named("trigger", run.event),
        ...named("workflow", run.name),
        branch: run.head_branch ?? "",
        ...(fork ? { fork: true } : {}),
        parameters: githubRunParameters(project, run, fork),
        sha: run.head_sha,
        status,
        url: run.html_url,
        createdAt: epoch(run.created_at),
        ...opt("durationSeconds", spanned(status, started, ended)),
    };
};

// ---- gitlab: pipelines ----

// Pre-run states, including manual/scheduled (waiting on a person or clock); unrecognized reads as running.
const GITLAB_QUEUED = new Set(["created", "waiting_for_resource", "preparing", "pending", "manual", "scheduled"]);

export const gitlabStatus = (status: string): PipelineStatus => {
    switch (status) {
        case "success":
            return "success";
        case "failed":
            return "failed";
        case "canceled":
            return "canceled";
        case "skipped":
            return "skipped";
        default:
            return GITLAB_QUEUED.has(status) ? "queued" : "running";
    }
};

export interface GitlabPipeline {
    readonly id: number;
    readonly name?: string | null;
    readonly ref: string;
    readonly sha: string;
    readonly status: string;
    readonly web_url: string;
    readonly created_at: string;
    readonly updated_at?: string;
    // push | schedule | merge_request_event | web | api | trigger | …
    readonly source?: string;
}

// A pipelines-list row names neither its commit nor its author; listRuns joins both in from responses the vendor
// already returns.
export interface GitlabRunMeta {
    readonly title?: string;
    readonly authorName?: string;
    readonly authorAvatarUrl?: string;
    readonly trigger?: string;
}

// One pipelines-list row -> the normalized run; duration is the created-to-updated span (queue time included) until a
// webhook overwrites it with the true one. `meta` is optional; absent still yields a valid run.
export const gitlabRun = (project: Pick<ForgeProject, "repo" | "project">, pipeline: GitlabPipeline, meta: GitlabRunMeta = {}): PipelineRun => {
    const status = gitlabStatus(pipeline.status);
    const created = epoch(pipeline.created_at);
    const updated = epoch(pipeline.updated_at);
    // A named pipeline takes priority; fall back to the commit subject only when unnamed.
    const title = pipeline.name === "" ? meta.title : (pipeline.name ?? meta.title);
    const trigger = pipeline.source ?? meta.trigger;
    return {
        repo: project.repo,
        host: "gitlab",
        project: project.project,
        runId: pipeline.id,
        ...named("title", title),
        ...named("authorName", meta.authorName),
        ...named("authorAvatarUrl", meta.authorAvatarUrl),
        ...named("trigger", trigger),
        branch: pipeline.ref,
        parameters: gitlabRunParameters(project, undefined),
        sha: pipeline.sha,
        status,
        url: pipeline.web_url,
        createdAt: created,
        ...opt("durationSeconds", spanned(status, created, updated)),
    };
};

// Pipeline Hook payload shape differs from the list row (attributes nested, true duration present, no web_url on older
// instances); its own normalizer shares the status mapping.
export interface GitlabPipelineHook {
    readonly object_attributes: {
        readonly id: number;
        readonly name?: string | null;
        readonly ref: string;
        readonly sha: string;
        readonly status: string;
        readonly created_at: string;
        readonly duration?: number | null;
        readonly url?: string;
    };
    // `id` and `default_branch` are the forge's word on the project (main-line.ts), not on the run.
    readonly project: {
        readonly id?: number;
        readonly path_with_namespace: string;
        readonly web_url: string;
        readonly default_branch?: string | null;
    };
    readonly commit?: { readonly title?: string };
    // The hook is the one gitlab path that hands us an avatar outright, no /avatar lookup needed.
    readonly user?: { readonly id?: number; readonly name?: string; readonly username?: string; readonly avatar_url?: string };
}

// A pipeline runs in the project only for somebody who may run one there (a fork's runs in the fork), so whoever set it
// off works here. The list of pipelines names nobody, so a polled one carries the project alone.
const gitlabRunParameters = (project: Pick<ForgeProject, "project">, user: GitlabPipelineHook["user"]): InputParameter[] => [
    ...(user?.id === undefined ? [] : [forgeAccount("gitlab", { id: String(user.id), shown: user.username ?? user.name, trusted: RAN_ITSELF })]),
    forgeRepository("gitlab", project.project),
];

export const gitlabHookRun = (project: Pick<ForgeProject, "repo" | "project">, hook: GitlabPipelineHook): PipelineRun => {
    const attributes = hook.object_attributes;
    const title = attributes.name ?? hook.commit?.title;
    const author = hook.user?.name ?? hook.user?.username;
    return {
        repo: project.repo,
        host: "gitlab",
        project: project.project,
        runId: attributes.id,
        ...named("title", title),
        ...named("authorName", author),
        ...named("authorAvatarUrl", hook.user?.avatar_url),
        branch: attributes.ref,
        parameters: gitlabRunParameters(project, hook.user),
        sha: attributes.sha,
        status: gitlabStatus(attributes.status),
        url: attributes.url ?? `${hook.project.web_url}/-/pipelines/${attributes.id}`,
        createdAt: epoch(attributes.created_at),
        ...opt("durationSeconds", attributes.duration ?? undefined),
    };
};
