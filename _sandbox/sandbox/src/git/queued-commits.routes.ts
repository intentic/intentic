import { landedCommitMessage } from "@intentic/sandbox-contract/state/landed-commit";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { ORPCError } from "@orpc/server";
import type { Caller } from "../auth/auth.js";
import { listedTo, provenanceOf } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { memberOfCaller } from "./attribution/commit-attribution.js";
import { commitStaged, type gitImplementer, type IndexRouteDeps } from "./index.routes.js";
import { type CommitDoor, createQueuedCommits, QueuedCommitFiring, type QueuedCommits } from "./ops/queued-commits.js";

// The routes of a commit queued on its message (ops/queued-commits.ts), answered alike in every copy: the queue is one
// per daemon, and a press names the copy it was made in by the view its request carries (git.routes.ts routesInView).

type QueuedServices = Pick<Services, "agents" | "events" | "logger">;

/** How a commit queued on its message commits in one copy: the commit route's own commit, refused over an unmerged path. */
export const commitDoor = (deps: IndexRouteDeps): CommitDoor => ({
    conflicted: async (repo) => (await deps.services.git.changedFiles(await deps.repoDir(repo))).conflicted.length > 0,
    commit: (repo, message, member) => commitStaged(deps, repo, message, member),
});

/** The daemon's one queue, committing in each copy through that copy's own door (`doorFor`). */
export const createGitQueuedCommits = (services: QueuedServices, doorFor: (view: GitView | undefined) => CommitDoor): QueuedCommits =>
    createQueuedCommits({
        events: services.events,
        // As the card holds it: still being written while its report has no outcome, and the sentence once it has one.
        drafting: (origin) => {
            const card = services.agents.get(origin);
            if (card === undefined) {
                return undefined;
            }
            const draft = card.landedMessageDraft;
            return {
                writing: draft !== undefined && draft.outcome === undefined,
                message: card.landedMessage === undefined ? undefined : landedCommitMessage(card.landedMessage),
            };
        },
        copyExists: (view) => view?.agent === undefined || services.agents.entry(view.agent) !== undefined,
        doorFor,
        changed: () => publishRuntimeChange("intents"),
        logger: services.logger,
    });

// One a caller is shown: their own press, or one whose conversation and copy they may see.
const shownTo = (services: Pick<Services, "agents">, caller: Caller | undefined, record: QueuedCommit): boolean => {
    if (caller !== undefined && record.by === caller.email) {
        return true;
    }
    return [record.origin, record.view?.agent].every((id) => {
        if (id === undefined) {
            return true;
        }
        const entry = services.agents.entry(id);
        return entry !== undefined && listedTo(caller, provenanceOf(entry));
    });
};

export interface QueuedCommitRouteDeps {
    readonly services: Pick<Services, "agents" | "auth">;
    readonly queued: QueuedCommits;
    readonly view: GitView | undefined;
    // Resolves a repo in this copy, NOT_FOUND for one outside it (git.routes.ts repoDir).
    readonly repoDir: (repo: string) => Promise<string>;
}

export const queuedCommitRoutes = (i: ReturnType<typeof gitImplementer>, { services, queued, view, repoDir }: QueuedCommitRouteDeps) => ({
    queueCommit: i.queueCommit.handler(async ({ input, context }) => {
        for (const repo of input.repos) {
            await repoDir(repo);
        }
        if (services.agents.entry(input.origin) === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "Unknown conversation." });
        }
        return queued.queue({
            view,
            origin: input.origin,
            repos: [...new Set(input.repos)],
            by: context.identity?.email,
            member: memberOfCaller(services, context.identity),
        });
    }),
    queuedCommits: i.queuedCommits.handler(({ context }) => ({
        commits: queued.list().filter((record) => shownTo(services, context.identity, record)),
    })),
    dropQueuedCommit: i.dropQueuedCommit.handler(({ input }) => {
        try {
            queued.drop(input.id);
        } catch (error) {
            if (error instanceof QueuedCommitFiring) {
                throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
        }
        return { ok: true as const };
    }),
});
