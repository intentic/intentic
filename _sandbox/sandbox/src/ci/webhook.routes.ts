import { createHmac } from "node:crypto";
import { keyedLock } from "@intentic/base/async";
import type { CiFeedEvent, CiJobFailure, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { Context } from "hono";
import { tokenEquals } from "../auth/auth.js";
import type { Services } from "../composition.js";
import type { AppEnv } from "../app-env.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { dispatchCiRun } from "./events.js";
import { forgeClientFor as ciClientFor } from "../forge/client.js";
import type { FetchFn } from "../forge/http.js";
import {
    type GithubRun,
    githubRun,
    githubStatus,
    type GitlabPipelineHook,
    gitlabHookRun,
    gitlabStatus,
} from "../forge/runs.js";
import { publishCiFeed } from "../seams/ci-feed-bus.js";
import { ciFeedRoute } from "./feed/ci-feed.js";
import { opt } from "../opt.js";
import { forgeOf } from "./main-line.js";
import { ciProjects, type CiProject } from "./projects.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { readBoundedText } from "../http/bounded-body.js";

// Public webhook receiver, gated by the per-sandbox secret (github HMACs the body, gitlab echoes it as a token); one
// route for both vendors. (2026-12-15) It hears issues and pull requests moving too, which go on the CI feed as an
// `item` frame naming which one moved and nothing it says: the forge-inbox extension reads the forge for that. An
// unmapped project's delivery is acknowledged and dropped, not an error. Verifies the sender
// and normalizes into a PipelineRun, or a job that ended; what a finished run means is ci/events.ts, shared with the
// poller, and a job that ended goes on the CI feed, a failed one with what the forge said of its failure, which main's
// fix agent hears there (the pipelines extension, since 2026-11-26). Either is answered as soon as it is understood, and
// what it sets going runs off the delivery's clock: GitHub calls a delivery failed that takes ten seconds to answer, and
// one run's failed jobs read and dispatched inline took a minute.

interface GithubDelivery {
    readonly action?: string;
    readonly workflow_run?: GithubRun & { readonly actor?: { readonly login?: string } };
    readonly workflow_job?: GithubJob;
    readonly repository?: GithubRepository;
    // (2026-12-15) An issue's or pull request's own events: only which one moved is read, never what it says.
    readonly issue?: { readonly number?: number; readonly pull_request?: object };
    readonly pull_request?: { readonly number?: number };
}

// (2026-12-15) A GitLab issue, merge request or note delivery, narrowed to which item moved.
interface GitlabItemHook {
    readonly object_attributes?: { readonly iid?: number; readonly action?: string; readonly noteable_type?: string };
    readonly issue?: { readonly iid?: number };
    readonly merge_request?: { readonly iid?: number };
    readonly project?: { readonly id?: number; readonly path_with_namespace: string; readonly default_branch?: string | null };
}

// Which issue or pull request a delivery says moved, for the CI feed's `item` frame (the forge-inbox extension's nudge).
type MovedItem = Omit<Extract<CiFeedEvent, { kind: "item" }>, "kind" | "repo" | "host" | "project">;

// Every delivery's repository: its stable id, its name now, and its default branch.
interface GithubRepository {
    readonly id?: number;
    readonly full_name?: string;
    readonly default_branch?: string | null;
}

// A `workflow_job` delivery's job, narrowed to what a failure needs.
interface GithubJob {
    readonly id: number;
    readonly run_id: number;
    readonly name: string;
    readonly workflow_name?: string | null;
    readonly head_branch?: string | null;
    readonly head_sha?: string;
    readonly html_url?: string | null;
    readonly conclusion?: string | null;
    readonly steps?: readonly { readonly name: string; readonly conclusion?: string | null }[];
    readonly runner_name?: string | null;
}

// A `Job Hook` delivery, narrowed the same way.
interface GitlabJobHook {
    readonly build_id: number;
    readonly pipeline_id: number;
    readonly build_name: string;
    readonly build_status: string;
    readonly build_allow_failure?: boolean;
    readonly build_failure_reason?: string;
    readonly ref: string;
    readonly tag?: boolean;
    readonly sha?: string;
    readonly project: { readonly id?: number; readonly path_with_namespace: string; readonly web_url?: string; readonly default_branch?: string | null };
}

// What a delivery says of the repository it is about, whichever forge and event sent it.
interface Sender {
    readonly path: string;
    readonly id?: number | undefined;
    readonly defaultBranch?: string | undefined;
}

const githubSender = (repository: GithubRepository | undefined): Sender | undefined =>
    repository?.full_name === undefined
        ? undefined
        : { path: repository.full_name, id: repository.id, defaultBranch: repository.default_branch ?? undefined };

const gitlabSender = (project: { readonly id?: number; readonly path_with_namespace: string; readonly default_branch?: string | null }): Sender => ({
    path: project.path_with_namespace,
    id: project.id,
    defaultBranch: project.default_branch ?? undefined,
});

// The workspace repo a delivery is about. The forge's id decides where the reconcile learned it (hooks.ts): a rename or a
// transfer changes the path every delivery carries, while the remote and the API keep working through redirects, so a
// match on the path alone would drop every delivery without a word. The path is the fallback for a repository whose id
// is not known yet.
const projectOf = async (services: Services, host: "github" | "gitlab", sender: Sender): Promise<CiProject | undefined> => {
    const candidates = (await ciProjects(services)).filter((candidate) => candidate.account.provider === host);
    if (sender.id !== undefined) {
        const forges = await services.ciStore.forges();
        const known = candidates.find((candidate) => forgeOf(forges, candidate)?.id === sender.id);
        if (known !== undefined) {
            return known;
        }
    }
    const wanted = sender.path.toLowerCase();
    return candidates.find((candidate) => candidate.project.toLowerCase() === wanted);
};

// What the forge said of a job that failed, for its frame on the CI feed; undefined for any other phase or outcome, and for
// a GitLab job allowed to fail, which fails nothing. A job's own webhook carries no annotations, and says nothing of what
// set its run off, which the run's own deliveries said (`trigger`, from the runs cache).
const githubJobFailure = (job: GithubJob): CiJobFailure | undefined => {
    if (job.conclusion === undefined || job.conclusion === null || githubStatus("completed", job.conclusion) !== "failed") {
        return undefined;
    }
    const steps = (job.steps ?? []).filter((step) => step.conclusion === "failure").map((step) => step.name);
    return { jobId: job.id, ...opt("step", steps[0]), steps, ...opt("runner", job.runner_name ?? undefined) };
};

const gitlabJobFailure = (hook: GitlabJobHook): CiJobFailure | undefined =>
    hook.build_status !== "failed" || hook.build_allow_failure === true || hook.tag === true
        ? undefined
        : { jobId: hook.build_id, ...opt("reason", hook.build_failure_reason) };

// A job that ended, passed or failed, as the CI feed tells a program of it (feed/ci-feed.ts): the Deployments extension
// deploys the moment the job publishing its images passes, before the rest of its run ends, and main's fix agent hears a
// failed one. Only the forge's own verdicts: a job still going is not one, and a GitLab tag's job names no branch.
type CompletedJob = Omit<Extract<CiFeedEvent, { kind: "job" }>, "kind" | "repo" | "project" | "failed">;

const githubCompletedJob = (job: GithubJob, webBase: string): CompletedJob | undefined =>
    job.conclusion === undefined || job.conclusion === null || job.head_sha === undefined || job.head_branch === undefined || job.head_branch === null
        ? undefined
        : {
              host: "github",
              runId: job.run_id,
              ...opt("workflow", job.workflow_name ?? undefined),
              job: job.name,
              branch: job.head_branch,
              sha: job.head_sha,
              status: githubStatus("completed", job.conclusion),
              url: job.html_url ?? `${webBase}/actions/runs/${job.run_id}/job/${job.id}`,
          };

const GITLAB_ENDED: ReadonlySet<string> = new Set(["success", "failed", "canceled", "skipped"]);

const gitlabCompletedJob = (hook: GitlabJobHook, webBase: string): CompletedJob | undefined =>
    !GITLAB_ENDED.has(hook.build_status) || hook.tag === true || hook.sha === undefined
        ? undefined
        : {
              host: "gitlab",
              runId: hook.pipeline_id,
              job: hook.build_name,
              branch: hook.ref,
              sha: hook.sha,
              status: gitlabStatus(hook.build_status),
              url: `${hook.project.web_url ?? webBase}/-/jobs/${hook.build_id}`,
          };

// A run as the board and the automations hear of it, at every phase: what failed in it read first, so the wake payload
// and the view name what broke (a failure of that read degrades to names-less), then cached, announced and, once it has
// a result, dispatched.
const announceRun = async (
    services: Services,
    host: "github" | "gitlab",
    project: CiProject,
    delivered: PipelineRun,
    author: { id: string; name: string },
    fetchFn: FetchFn,
): Promise<void> => {
    let run = delivered;
    if (run.status === "failed") {
        const failedJobs = await ciClientFor(host, fetchFn)
            .failedJobs(project, run.runId)
            .catch(() => []);
        run = failedJobs.length > 0 ? { ...run, failedJobs } : run;
    }
    services.ciRuns.upsert(run);
    // Every delivery, in-flight or finished, is when the board and CI-shaped watches learn a run moved (2026-10-20).
    publishRuntimeChange("ci");
    // A run still in flight dispatches nothing: automations and the feed hear one that ended only (ciResultOf).
    await dispatchCiRun(services, project, run, author);
};

// What a delivery says: who sent it, and a run normalizer or a job that moved (failed, perhaps); undefined for a ping or an
// unconsumed event. Every phase counts (2026-10-20): an open board and a CI-shaped watch learn of a run moving from
// these, where they once heard only of runs that ended.
interface Understood {
    readonly sender: Sender;
    readonly author: { readonly id: string; readonly name: string };
    readonly toRun?: (project: { repo: string; project: string }) => PipelineRun;
    readonly jobMoved: boolean;
    // What the forge said of a job that failed, which rides its frame (`failed`).
    readonly failure?: CiJobFailure | undefined;
    // A job that ended, for the CI feed; its URL is the forge's, or built from the project's page once that is known.
    readonly completedJob?: ((webBase: string) => CompletedJob | undefined) | undefined;
    // (2026-12-15) An issue or pull request that moved: a nudge on the CI feed, its words never carried.
    readonly item?: MovedItem | undefined;
}

// GitHub's issue and pull request events, the ones a hook registered by hooks.ts delivers (forge/github.ts).
const GITHUB_ITEM_EVENTS: ReadonlySet<string> = new Set(["issues", "issue_comment", "pull_request", "pull_request_review"]);

const githubItemOf = (event: string, delivery: GithubDelivery): MovedItem => {
    const pull = event === "pull_request" || event === "pull_request_review" || delivery.issue?.pull_request !== undefined;
    const number = delivery.pull_request?.number ?? delivery.issue?.number;
    return { item: pull ? "pull" : "issue", ...opt("number", number), ...opt("action", delivery.action) };
};

// GitLab's: an issue (confidential too), a merge request, and a note on either.
const GITLAB_ITEM_EVENTS: ReadonlySet<string> = new Set([
    "Issue Hook",
    "Confidential Issue Hook",
    "Merge Request Hook",
    "Note Hook",
    "Confidential Note Hook",
]);

export const gitlabItemOf = (event: string, hook: GitlabItemHook): MovedItem | undefined => {
    const attributes = hook.object_attributes;
    if (event === "Note Hook" || event === "Confidential Note Hook") {
        const on = attributes?.noteable_type;
        if (on === "Issue") {
            return { item: "issue", ...opt("number", hook.issue?.iid), action: "note" };
        }
        // A note on a commit or a snippet moves no item on the board.
        return on === "MergeRequest" ? { item: "pull", ...opt("number", hook.merge_request?.iid), action: "note" } : undefined;
    }
    return { item: event === "Merge Request Hook" ? "pull" : "issue", ...opt("number", attributes?.iid), ...opt("action", attributes?.action) };
};

const githubDeliveryOf = (event: string | undefined, delivery: GithubDelivery): Understood | undefined => {
    const sender = githubSender(delivery.repository);
    if (sender === undefined) {
        return undefined;
    }
    if (event !== undefined && GITHUB_ITEM_EVENTS.has(event)) {
        return { sender, author: { id: "github", name: "github" }, jobMoved: false, item: githubItemOf(event, delivery) };
    }
    if (event === "workflow_job" && delivery.workflow_job !== undefined) {
        const job = delivery.workflow_job;
        return {
            sender,
            author: { id: "github", name: "github" },
            jobMoved: true,
            failure: delivery.action === "completed" ? githubJobFailure(job) : undefined,
            completedJob: delivery.action === "completed" ? (webBase) => githubCompletedJob(job, webBase) : undefined,
        };
    }
    if (event === "workflow_run" && delivery.workflow_run !== undefined) {
        const run = delivery.workflow_run;
        const login = run.actor?.login;
        return {
            sender,
            author: login === undefined ? { id: "github", name: "github" } : { id: login, name: login },
            toRun: (project) => githubRun(project, run),
            jobMoved: false,
        };
    }
    return undefined;
};

const gitlabDeliveryOf = (
    event: string | undefined,
    payload: Partial<GitlabJobHook> | Partial<GitlabPipelineHook> | GitlabItemHook,
): Understood | undefined => {
    if (event !== undefined && GITLAB_ITEM_EVENTS.has(event)) {
        // SAFETY: the delivery's event header names an item hook, whose fields are each checked for presence below.
        const hook = payload as GitlabItemHook;
        const item = hook.project === undefined ? undefined : gitlabItemOf(event, hook);
        return hook.project === undefined || item === undefined
            ? undefined
            : { sender: gitlabSender(hook.project), author: { id: "gitlab", name: "gitlab" }, jobMoved: false, item };
    }
    if (event === "Job Hook") {
        const delivery = payload as Partial<GitlabJobHook>;
        if (delivery.project === undefined || typeof delivery.build_id !== "number" || typeof delivery.pipeline_id !== "number") {
            return undefined;
        }
        const hook = delivery as GitlabJobHook;
        return {
            sender: gitlabSender(delivery.project),
            author: { id: "gitlab", name: "gitlab" },
            jobMoved: true,
            failure: gitlabJobFailure(hook),
            completedJob: (webBase) => gitlabCompletedJob(hook, webBase),
        };
    }
    const delivery = payload as Partial<GitlabPipelineHook>;
    if (event !== "Pipeline Hook" || delivery.object_attributes === undefined || delivery.project === undefined) {
        return undefined;
    }
    const user = delivery.user;
    return {
        sender: gitlabSender(delivery.project),
        author:
            user?.name !== undefined || user?.username !== undefined
                ? { id: user.username ?? user.name ?? "gitlab", name: user.name ?? user.username ?? "gitlab" }
                : { id: "gitlab", name: "gitlab" },
        toRun: (project) => gitlabHookRun(project, delivery as GitlabPipelineHook),
        jobMoved: false,
    };
};

// A job that ended, handed on to the CI feed, passed or failed, a failure with what the forge said of it and what set its
// run off where the runs cache knows. Whether the delivery was one.
const handedOffJob = (services: Services, project: CiProject, understood: Understood): boolean => {
    const completed = understood.completedJob?.(`${project.account.scheme}://${project.account.host}/${project.project}`);
    if (completed === undefined) {
        return false;
    }
    const { failure } = understood;
    const trigger = failure === undefined ? undefined : services.ciRuns.known(project.repo, completed.runId)?.trigger;
    publishCiFeed({
        kind: "job",
        ...completed,
        repo: project.repo,
        project: project.project,
        ...opt("failed", failure === undefined ? undefined : { ...failure, ...opt("trigger", trigger) }),
    });
    return true;
};

// Ample room for a workflow run or job delivery, while bounding the memory an unauthenticated caller can make the
// daemon allocate before the HMAC or token check.
export const CI_WEBHOOK_PAYLOAD_MAX = 1024 * 1024;

type Header = (name: string) => string | undefined;

// Why a delivery is not the forge's own, or undefined when it is: GitHub signs the body with the shared secret, GitLab
// sends the secret itself as a token.
const unsigned = (host: "github" | "gitlab", header: Header, raw: string, secret: string): string | undefined => {
    if (host === "github") {
        const expected = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
        return tokenEquals(header("x-hub-signature-256") ?? "", expected) ? undefined : "bad signature";
    }
    return tokenEquals(header("x-gitlab-token") ?? "", secret) ? undefined : "bad token";
};

// What a verified delivery says, read by its vendor's event header.
const understand = (host: "github" | "gitlab", header: Header, payload: unknown): Understood | undefined =>
    // SAFETY: the body is the forge's signed or token-gated delivery; every field the readers use is checked for
    // presence before use, so a partial shape is all the cast claims.
    host === "github"
        ? githubDeliveryOf(header("x-github-event"), payload as GithubDelivery)
        : gitlabDeliveryOf(header("x-gitlab-event"), payload as Partial<GitlabJobHook> | Partial<GitlabPipelineHook> | GitlabItemHook);

export const createCiWebhookRoute = (services: Services, fetchFn: FetchFn = fetch) => {
    // One repository's runs are announced in the order their deliveries arrived, each after the last has finished:
    // whether a run broke or fixed its branch is read against the conclusion the run before it recorded.
    const inOrder = keyedLock<string>();
    return async (c: Context<AppEnv, "/ci/webhook/:host">): Promise<Response> => {
        const host = c.req.param("host");
        if (host !== "github" && host !== "gitlab") {
            return c.json({ error: "unknown host" }, 404);
        }
        // Count the bytes as they arrive: a public caller must not make the daemon hold an unbounded body before its
        // signature or token is checked, and a chunked delivery has no Content-Length to check up front.
        const body = await readBoundedText(c.req.raw, CI_WEBHOOK_PAYLOAD_MAX);
        if (body.kind === "tooLarge") {
            return c.json({ error: "payload too large" }, 413);
        }
        if (body.kind === "invalid") {
            return c.json({ error: "invalid payload" }, 400);
        }
        const raw = body.value;
        const refused = unsigned(host, (name) => c.req.header(name), raw, await services.ciStore.secret());
        if (refused !== undefined) {
            return c.json({ error: refused }, 401);
        }
        let payload: unknown;
        try {
            payload = JSON.parse(raw);
        } catch {
            return c.json({ error: "invalid payload" }, 400);
        }

        const understood = understand(host, (name) => c.req.header(name), payload);
        if (understood === undefined) {
            return c.json({ ok: true, ignored: true });
        }
        const { sender, author, toRun, jobMoved } = understood;

        const project = await projectOf(services, host, sender);
        if (project === undefined) {
            return c.json({ ok: true, ignored: true });
        }
        // Every delivery says it again, so a default branch changed on the forge reaches main's fix agent with the next
        // one; written only when it says something new.
        try {
            await services.ciStore.learnForge(project.repo, project.project, {
                id: sender.id,
                path: sender.path,
                defaultBranch: sender.defaultBranch,
            });
        } catch (error) {
            services.logger.warn({ err: error, repo: project.repo }, "ci: what the delivery said of its repository was not kept");
        }
        if (understood.item !== undefined) {
            // An issue or pull request moved: the forge-inbox extension reads the forge itself for what it says now.
            publishCiFeed({ kind: "item", repo: project.repo, host, project: project.project, ...understood.item });
            return c.json({ ok: true });
        }
        if (jobMoved) {
            // A job's phase is not in the runs cache, but an open run's job graph and a watch on it read it fresh.
            publishRuntimeChange("ci");
        }
        if (handedOffJob(services, project, understood)) {
            return c.json({ ok: true });
        }
        if (toRun === undefined) {
            return c.json({ ok: true, ignored: true });
        }
        // Off the delivery's clock, like a failed job.
        const run = toRun(project);
        void inOrder(project.repo, async () => {
            try {
                await announceRun(services, host, project, run, author, fetchFn);
            } catch (error) {
                services.logger.error({ err: error, repo: project.repo, runId: run.runId }, "ci: the finished run could not be announced");
            }
        });
        return c.json({ ok: true });
    };
};

// CI webhook receiver, secret-gated in the handler; completed pipelines wake `ci` listener automations. Beside it, what it
// heard as a stream for programs (feed/ci-feed.ts): an extension reaches it by declaring `GET /ci/feed` in its
// `permissions.daemon`, and no agent or panel token does (protocol/raw/raw-routes.ts).
export const ciWebhookRawRoutes = defineRawRoutes((services: Services) => ({
    "POST /ci/webhook/{host}": createCiWebhookRoute(services),
    "GET /ci/feed": ciFeedRoute(),
}));
