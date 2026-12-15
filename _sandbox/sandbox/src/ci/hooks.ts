import { serialLock } from "@intentic/base/async";
import { createHash } from "node:crypto";
import type { Logger } from "pino";
import type { CapabilitiesStore } from "../capabilities/capabilities-store.js";
import type { CiStore } from "./ci-store.js";
import { ciInputOf, createCiFailureLog, vendorStatusOf } from "./logs/ci-failure-log.js";
import { CiRateLimited } from "../forge/refusals.js";
import { forgeClientFor } from "../forge/client.js";
import type { FetchFn } from "../forge/http.js";
import { ciProjects, type CiProject } from "./projects.js";
import { whileHolds, type WhileHolds } from "../seams/gates/while-holds.js";

// Reconciles each mapped repo's CI webhook against this sandbox's public receiver: at boot, whenever what a pass maps
// moves (an account connected or dropped, a repo made or removed, a remote added or repointed, each told by its event:
// `noticeChange`), and on an interval only while some repo maps to a connected account, since the forge pushes nothing
// when a hook is deleted or the repository moves. A failed registration or missing public URL degrades a repo to a
// WARNING with the manual recipe (GET /ci/runs); an unmapped repo's hook is removed only while its account stays
// connected. Each pass also learns what the forge says of each repository (its id, where it lives now, its default
// branch) into the CI store, which deliveries are matched by (webhook.routes.ts) and main's line is read from
// (main-line.ts).

const RECONCILE_INTERVAL_MS = 10 * 60_000;

// One receiver URL per vendor host; every repo of that host shares it, and it doubles as the hook's identity.
export const webhookUrlFor = (publicUrl: string, host: "github" | "gitlab"): string => `${publicUrl.replace(/\/+$/, "")}/ci/webhook/${host}`;

const manualRecipe = (project: CiProject, url: string, secret: string): string => {
    const settings =
        project.account.provider === "github"
            ? `https://${project.account.host}/${project.project}/settings/hooks`
            : `${project.account.apiBase.replace(/\/api\/v4$/, "")}/${project.project}/-/hooks`;
    const events =
        project.account.provider === "github"
            ? `content type application/json, the "Workflow runs", "Workflow jobs", "Issues", "Issue comments", "Pull requests" and "Pull request reviews" events`
            : `the "Pipeline events", "Job events", "Issues events", "Confidential issues events", "Merge request events", "Comments" and "Confidential comments" triggers`;
    return `Add it manually at ${settings}: payload URL ${url}, secret ${secret}, ${events}.`;
};

const scopeHint = (project: CiProject): string =>
    project.account.provider === "github"
        ? `creating webhooks needs admin:repo_hook on a classic PAT (or the "Webhooks: write" repo permission on a fine-grained token)`
        : `creating webhooks needs the api scope and at least the Maintainer role on the project`;

// When a spent rate limit lifts, in the words a warning reads it by.
const liftsAt = (until: number): string => `${new Date(until).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// Why the vendor refused, in words: its status, never its response body. A 404 or 403 on the hooks API is almost always
// a token without admin rights on the repository (or a repository that is not yours), which the vendor will not say;
// a spent rate limit is the one 403 that says so in its headers (forge/refusals.ts), and is nothing about rights.
const refusalOf = (error: unknown): string => {
    if (error instanceof CiRateLimited) {
        return `the connected token's API rate limit is spent until ${liftsAt(error.until)}`;
    }
    const status = vendorStatusOf(error);
    if (status === 401) {
        return "the connected token was refused";
    }
    if (status === 403 || status === 404) {
        return "the connected token has no admin rights on it";
    }
    return status === undefined ? "the request did not go through" : `the request was refused (${status})`;
};

// The warning a refused registration leaves. A spent limit says nothing of the token's rights, so the scope hint would
// send the owner the wrong way.
const refused = (project: CiProject, refusal: string, limited: boolean, url: string, secret: string): HookWarning => ({
    reason: `Can't register a pipeline webhook on ${project.project}: ${refusal}${limited ? "" : `; ${scopeHint(project)}`}. Its runs are polled instead, so they show up a little later.`,
    recipe: manualRecipe(project, url, secret),
});

// reason (why the hook isn't live) is visible to any viewer; recipe carries the signing secret and is operator-only
// (ci.routes.ts gates it), absent when there is no public URL to paste it into.
export interface HookWarning {
    readonly reason: string;
    readonly recipe?: string;
}

export interface CiHookReconciler {
    readonly start: () => void;
    readonly stop: () => void;
    // One reconcile pass; start runs it immediately, then on the interval while a repo is mapped; also for tests.
    readonly reconcile: () => Promise<void>;
    // What an event that may move the mapping calls (a capability write, the repo set, a repo's refs or config): a pass
    // runs only when the repos, projects or accounts mapped differ from what the last pass mapped.
    readonly noticeChange: () => Promise<void>;
    // repo → why its hook isn't live (+ the manual recipe). Empty ⇒ every mapped repo is wired.
    readonly warnings: () => ReadonlyMap<string, HookWarning>;
    // Hears the end of every pass: what the poller reads `warnings` again on (poller.ts).
    readonly onPass: (listener: () => void) => () => void;
}

interface HookServices {
    readonly workspace: { readonly root: string };
    readonly capabilities: CapabilitiesStore;
    readonly ciStore: CiStore;
    readonly config: { readonly sandbox: { readonly publicUrl: string } };
    readonly logger: Logger;
}

// What the forge says of the repository now, kept for the deliveries to be matched by; best-effort, since the hook
// itself does not need it. A remote naming an old path still works through the forge's redirects, which is exactly
// why nothing else would ever say so. A token that cannot read writes its line once and backs off (ci-failure-log.ts).
const forgeLearner = (services: HookServices, fetchFn: FetchFn): ((project: CiProject) => Promise<void>) => {
    const unread = createCiFailureLog(services.logger, "ci: the repository could not be read", "ci: the repository can be read again");
    return async (project) => {
        const input = ciInputOf(project);
        if (!unread.due(project.repo, input)) {
            return;
        }
        try {
            const repository = await forgeClientFor(project.account.provider, fetchFn).repository(project);
            await services.ciStore.learnForge(project.repo, project.project, repository);
            unread.succeeded(project.repo);
            if (repository.path.toLowerCase() !== project.project.toLowerCase()) {
                services.logger.warn(
                    { repo: project.repo, remote: project.project, path: repository.path },
                    "ci: the repository's remote names it by an old path",
                );
            }
        } catch (error) {
            unread.failed(project.repo, error, input);
        }
    };
};

interface HookPass {
    readonly url: string;
    readonly secret: string;
    // What the previous pass found, and the repos it covered.
    readonly before: ReadonlyMap<string, HookWarning>;
    readonly covered: ReadonlySet<string>;
}

// Registers one repo's hook and answers why it is not live, if it is not. A failed registration writes its line once and
// backs off, up to an hour between asks, or until the token or the mapping changes for a 401 or 404
// (ci-failure-log.ts); meanwhile what the last attempt found stands.
const hookRegistrar = (logger: Logger, fetchFn: FetchFn): ((project: CiProject, pass: HookPass) => Promise<HookWarning | undefined>) => {
    const unregistered = createCiFailureLog(logger, "ci: webhook registration failed", "ci: webhook registration works again");
    return async (project, { url, secret, before, covered }) => {
        const input = ciInputOf(project);
        if (!unregistered.due(project.repo, input)) {
            return before.get(project.repo);
        }
        try {
            await forgeClientFor(project.account.provider, fetchFn).ensureHook(project, { url, secret });
            unregistered.succeeded(project.repo);
            return undefined;
        } catch (error) {
            // The plain reason leads and the vendor's raw answer stays in the log: a JSON body in the page header
            // read as a crash, with the one useful sentence after it.
            unregistered.failed(project.repo, error, input);
            const limited = error instanceof CiRateLimited;
            return limited && covered.has(project.repo) ? before.get(project.repo) : refused(project, refusalOf(error), limited, url, secret);
        }
    };
};

// What a pass maps, as one string: each repo, its project and its account (the token hashed, so a new one reads as a
// change: a refusal the old one earned says nothing of it). Equal to the last pass's, nothing a pass reads has moved.
const mappingKey = (projects: readonly CiProject[]): string =>
    JSON.stringify(
        projects.map((project) => [
            project.repo,
            project.project,
            project.account.provider,
            project.account.host,
            createHash("sha256").update(project.account.token).digest("hex"),
        ]),
    );

export const createCiHookReconciler = (services: HookServices, fetchFn: FetchFn = fetch): CiHookReconciler => {
    const warnings = new Map<string, HookWarning>();
    // Previous pass's wired hooks, keyed by host+project; diffing against it finds an unmapped repo's hook.
    let wired = new Map<string, CiProject>();
    // What the last pass mapped (mappingKey), undefined before the first.
    let mapped: string | undefined;
    // The drift interval, armed while the last pass mapped a repo.
    let drift: WhileHolds | undefined;
    const passListeners = new Set<() => void>();
    const serially = serialLock();
    // A pass every ten minutes per repo.
    const learn = forgeLearner(services, fetchFn);
    const register = hookRegistrar(services.logger, fetchFn);

    const reconcileOnce = async (): Promise<void> => {
        const projects = await ciProjects(services);
        const publicUrl = services.config.sandbox.publicUrl;
        const secret = await services.ciStore.secret();
        // A repo the last pass covered keeps what it found while the limit is spent: nothing new is known of it.
        const before = new Map(warnings);
        const covered = new Set([...wired.values()].map((project) => project.repo));
        warnings.clear();
        const next = new Map<string, CiProject>();
        for (const project of projects) {
            next.set(`${project.account.provider}\n${project.project}`, project);
            await learn(project);
            if (publicUrl === "") {
                warnings.set(project.repo, { reason: `Pipeline webhooks are off: this sandbox has no public URL for the provider to deliver to.` });
                continue;
            }
            const warning = await register(project, { url: webhookUrlFor(publicUrl, project.account.provider), secret, before, covered });
            if (warning !== undefined) {
                warnings.set(project.repo, warning);
            }
        }
        // Removes the hook only if its account is still connected; otherwise there is no token to delete it with.
        for (const [key, project] of wired) {
            if (!next.has(key) && publicUrl !== "") {
                await forgeClientFor(project.account.provider, fetchFn)
                    .removeHook(project, webhookUrlFor(publicUrl, project.account.provider))
                    .catch((error: unknown) => services.logger.warn({ err: error, repo: project.repo }, "ci: stale hook removal failed"));
            }
        }
        wired = next;
        mapped = mappingKey(projects);
    };

    // Serializes reconcile calls; a manual call during the interval's pass chains after it instead of racing two hook
    // lists. Every pass, whatever it met, is told: the interval and the poller each look again at what it left.
    const reconcile = (): Promise<void> =>
        serially(reconcileOnce).finally(() => {
            void drift?.recheck();
            for (const listener of passListeners) {
                listener();
            }
        });
    const reconcileLogged = (): void => void reconcile().catch((error: unknown) => services.logger.warn({ err: error }, "ci: hook reconcile failed"));

    return {
        reconcile,
        noticeChange: async () => {
            // Asked only of a started reconciler, so a role that keeps no hooks never reads the forge for an event.
            if (drift !== undefined && mappingKey(await ciProjects(services)) !== mapped) {
                await reconcile();
            }
        },
        warnings: () => warnings,
        onPass: (listener) => {
            passListeners.add(listener);
            return () => passListeners.delete(listener);
        },
        start: () => {
            drift ??= whileHolds(
                () => mapped !== undefined && mapped !== mappingKey([]),
                () => {
                    // allow(product-polling): a forge pushes no change to a hook (deleted, disabled) or to where its repository lives; only while a repo maps to a connected account, and an account, repo or remote changing reconciles at once.
                    const timer = setInterval(reconcileLogged, RECONCILE_INTERVAL_MS);
                    return () => clearInterval(timer);
                },
            );
            reconcileLogged();
        },
        stop: () => {
            drift?.stop();
            drift = undefined;
        },
    };
};
