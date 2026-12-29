import type { CommitResult, OriginAgent, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { gitContract } from "@intentic/sandbox-contract/contracts/git.contract";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { withRederivedRepo } from "../conversations/land/rederive.js";
import type { RepoLockMode } from "../store/git/repo-lock.js";
import { attributionFor, memberOfCaller } from "./attribution/commit-attribution.js";
import { commitAsPanel } from "./attribution/panel-commit.js";
import { jailMayRun } from "../agent/run/placement/jail-placement.js";
import type { GitRunner } from "@intentic/base/git";
import { syncProjectExclude } from "../workspace/layout/git-layout.js";
import { stageHold } from "./changes/index-preflight.js";
import { NotEmbeddedRepository } from "./gitlinks/gitlinks.js";
import type { IndexTargets } from "./changes/index-targets.js";
import { gitFailureReason } from "./git.js";
import { parsableMessage } from "./ops/commit-message.js";
import { createIndexRuns, IndexRunBusy } from "./ops/index-run.js";
import { opt } from "../opt.js";
import { ROOT_REPO } from "../workspace/layout/repo-discovery.js";

// The routes that write the index for the Changes panel: the one-request stage and commit (kept for every caller that
// is not the panel: an agent's API, the settings save before a land), and the stage/commit runs the panel uses, which
// answer at once and are polled (ops/index-run.ts). Apart from git.routes.ts the way push-run.ts is, sharing its repo
// lock and scan through `IndexRouteDeps`.

export const gitImplementer = () => implement(gitContract).$context<OrpcContext>();
type GitImplementer = ReturnType<typeof gitImplementer>;

export interface IndexRouteDeps {
    readonly services: Services;
    // Resolves and heals a repo id, NOT_FOUND for an unknown one.
    readonly repoDir: (repo: string) => Promise<string>;
    readonly onRepo: <T>(repo: string, task: (dir: string) => Promise<T>, mode?: RepoLockMode) => Promise<T>;
    readonly whileCommitting: <T>(repo: string, run: () => Promise<T>) => Promise<T>;
    readonly invalidateScan: () => void;
    readonly targets: IndexTargets;
    readonly lightChip: (repo: string, dir: string, origin: string) => Promise<void>;
    // Files staged one by one or by the row: both of these go ahead of a land's derived writers and take what those
    // write afterwards (chip-moves.ts).
    readonly stageByHand: (repo: string, dir: string, paths: readonly string[]) => Promise<void>;
    // One repo's review row and the agents it names, for a commit's answer (git.routes.ts scanRepo / identifyOrigins).
    readonly scanRepo: (repo: string, dir: string) => Promise<RepoChanges | undefined>;
    readonly identifyOrigins: (repos: readonly RepoChanges[]) => Record<string, OriginAgent>;
}

// Counting and staging must see the generated outputs too, even when pressed as soon as a land completes.
const onReadyRepo = async <T>(deps: IndexRouteDeps, repo: string, task: (dir: string) => Promise<T>): Promise<T> => {
    const dir = await deps.repoDir(repo);
    return withRederivedRepo(dir, (run) => deps.onRepo(repo, run), () => task(dir));
};

// A person's commit from the Changes panel runs the repository's own hooks, as at a terminal, unless a jailed turn could
// have written them: then none run (panel-commit.ts commitAsPanel).
const commitFromPanel = async (
    services: Parameters<typeof commitAsPanel>[0] & Parameters<typeof jailMayRun>[0],
    commit: Parameters<typeof commitAsPanel>[1],
    git?: GitRunner,
): Promise<boolean> => commitAsPanel(services, commit, (await jailMayRun(services)) === undefined ? "run" : "skip", git);

/**
 * Root's pointer to `repo`, moved in a commit of root's own after a person's commit inside it, where root declares it a
 * submodule and its pointer followed that checkout (gitlinks/submodule-follow.ts), signed for the same person. Run under
 * root's lock once `repo`'s is released, since the repo locks never nest. Never throws: the commit in `repo` stands
 * whatever happens here, and a pointer left behind is the row a person commits by hand, as before.
 */
const followInRoot = async (deps: IndexRouteDeps, repo: string, member: string | undefined): Promise<void> => {
    if (repo === ROOT_REPO) {
        return;
    }
    try {
        const { signer } = await attributionFor(deps.services, member);
        const followed = await deps.onRepo(ROOT_REPO, (dir) => deps.services.git.followSubmoduleCommit(dir, repo, signer));
        if (followed !== undefined) {
            deps.invalidateScan();
            deps.services.logger.info({ repo, pointer: followed }, "root recorded its submodule's new commit");
        }
    } catch (error) {
        deps.services.logger.warn({ err: error, repo }, "root's pointer did not follow its submodule's commit; its row waits for a commit by hand");
    }
};

/**
 * The commit route's own commit of what the index holds, with no stage first, for a commit made on a person's earlier
 * press rather than a request (ops/queued-commits.ts): committing on every window's Changes answer from before the
 * lock, signed for `member`, and git's refusal thrown as its own words. False when the index held nothing.
 */
export const commitStaged = (deps: IndexRouteDeps, repo: string, message: string, member: string | undefined): Promise<boolean> =>
    deps.whileCommitting(repo, async () => {
        const committed = await onReadyRepo(deps, repo, (dir) =>
            deps.services.perf.track("git.commit", { repo, queued: true }, async () => {
                try {
                    return await commitFromPanel(deps.services, { repo, dir, message: parsableMessage(message), member });
                } catch (error) {
                    throw new Error(gitFailureReason(error, "git refused the commit"), { cause: error });
                } finally {
                    deps.invalidateScan();
                }
            }),
        );
        if (committed) {
            await followInRoot(deps, repo, member);
        }
        return committed;
    });

// Index-only like stage: the folder stays on disk, so no checkpoint either. A path that is no embedded repository's gitlink
// refuses the call whole, as a BAD_REQUEST naming it (GitHub issue #69).
const stopTrackingRoute = (i: GitImplementer, deps: IndexRouteDeps) =>
    i.stopTracking.handler(({ input }) =>
        onReadyRepo(deps, input.repo, (dir) =>
            deps.services.perf.track("git.stage", { repo: input.repo }, async () => {
                try {
                    await deps.services.git.stopTracking(dir, input.paths);
                } catch (error) {
                    if (error instanceof NotEmbeddedRepository) {
                        throw new ORPCError("BAD_REQUEST", { message: error.message });
                    }
                    throw error;
                }
                deps.invalidateScan();
                return { ok: true } as const;
            }),
        ),
    );

// Re-reads only the just-committed repo, inside the lock, instead of a full rescan: a land landing between commit and
// read would describe a tree the commit didn't make. `scanRepo` takes no lock, so this isn't reentrant. A repo with
// nothing left to show (the scan's own inclusion rule) comes back without `changes`; the client drops the row.
const commitAnswer = async (deps: IndexRouteDeps, repo: string, dir: string, committed: boolean): Promise<CommitResult> => {
    const changes = await deps.scanRepo(repo, dir);
    const originAgents = deps.identifyOrigins(changes === undefined ? [] : [changes]);
    return { committed, ...opt("changes", changes), ...opt("originAgents", Object.keys(originAgents).length > 0 ? originAgents : undefined) };
};

// One commit shape: `stage` (whole repo, scope, or paths) decides what enters the index; there is no path-scoped
// `commit --only`. `stage` runs inside the repo lock so a land can't slip in between. Marked committing before the lock:
// queued behind a land still counts as running to the user.
const commitRoute = (i: GitImplementer, deps: IndexRouteDeps) =>
    i.commit.handler(({ input, context }) => {
        // Signed for the person who pressed it, and trailed with the conversations whose work it takes.
        const member = memberOfCaller(deps.services, context.identity);
        return deps.whileCommitting(input.repo, async () => {
            const result = await onReadyRepo(deps, input.repo, (dir) =>
                deps.services.perf.track("git.commit", { repo: input.repo }, async () => {
                    // Carries git's own refusal text back as a CONFLICT, not an opaque 500 with nothing to act on.
                    try {
                        // Stages first, then always commits the whole index (never a partial commit); one spelling
                        // avoids a --no-verify path that would skip hooks inconsistently.
                        if (input.stage !== undefined) {
                            await deps.targets.stageTarget(input.repo, dir, input.stage);
                        }
                        // Repairs only spellings a conventional parser can't find a header in at all (`!` before the
                        // scope, no space after `:`); every other rule's verdict reaches the panel unchanged.
                        const committed = await commitFromPanel(deps.services, { repo: input.repo, dir, message: parsableMessage(input.message), member });
                        deps.invalidateScan();
                        return await commitAnswer(deps, input.repo, dir, committed);
                    } catch (error) {
                        // The index can move even on failure (staging happens before the commit), so the view is
                        // stale regardless.
                        deps.invalidateScan();
                        throw new ORPCError("CONFLICT", { message: gitFailureReason(error, "git refused the commit") });
                    }
                }),
            );
            if (result.committed) {
                await followInRoot(deps, input.repo, member);
            }
            return result;
        });
    });

export const indexRoutes = (i: GitImplementer, deps: IndexRouteDeps) => {
    const { services, targets } = deps;
    // One run set per router (one per daemon), like the push runs; nothing else reaches it.
    const runs = createIndexRuns({
        logger: services.logger,
        perf: services.perf,
        onRepo: (repo, task) => onReadyRepo(deps, repo, task),
        whileCommitting: deps.whileCommitting,
        invalidate: deps.invalidateScan,
        followCommit: (repo, member) => followInRoot(deps, repo, member),
        steps: {
            count: async (repo, dir, target) => {
                // Converged here as well as on every scan, so a run reached before the panel ever scanned this repo
                // still leaves a dependency dir out of what it stages.
                if (repo !== "root") {
                    await syncProjectExclude(dir);
                }
                return targets.stagedBy(repo, dir, target);
            },
            hold: stageHold,
            stage: targets.stageTarget,
            commit: (dir, message, git, by) => commitFromPanel(services, { ...by, dir, message: parsableMessage(message) }, git),
            answer: (repo, dir, committed) => commitAnswer(deps, repo, dir, committed),
        },
    });
    return {
        commit: commitRoute(i, deps),
        // Index-only: no checkpoint or history notification, since the worktree is untouched. A target means the whole
        // side, not just the rows a response could fit.
        stage: i.stage.handler(({ input }) => {
            const { repo, chip, paths } = input;
            const staging = (move: (dir: string) => Promise<void>) => (dir: string) =>
                services.perf.track("git.stage", { repo }, async () => {
                    await move(dir);
                    deps.invalidateScan();
                    return { ok: true } as const;
                });
            if (chip !== undefined) {
                return deps.onRepo(repo, staging((dir) => deps.lightChip(repo, dir, chip)), "index");
            }
            if (paths !== undefined) {
                return deps.onRepo(repo, staging((dir) => deps.stageByHand(repo, dir, paths)), "index");
            }
            // "Everything of some kind" counts what the writers are still to write, so it waits for them.
            return onReadyRepo(deps, repo, staging((dir) => targets.stageTarget(repo, dir, input)));
        }),
        stopTracking: stopTrackingRoute(i, deps),
        // Resolved before the run exists, so an unknown repo is a NOT_FOUND rather than a run that fails at once.
        indexRunStart: i.indexRunStart.handler(async ({ input: { repo, ...request }, context }) => {
            await deps.repoDir(repo);
            try {
                return runs.start(repo, { ...request, member: memberOfCaller(services, context.identity) });
            } catch (error) {
                if (error instanceof IndexRunBusy) {
                    throw new ORPCError("CONFLICT", { message: error.message });
                }
                throw error;
            }
        }),
        indexRunState: i.indexRunState.handler(({ input }) => runs.state(input.repo)),
        // Cancelling a settled run is harmless: there is no git left to kill.
        indexRunCancel: i.indexRunCancel.handler(({ input }) => {
            runs.cancel(input.repo);
            return { ok: true as const };
        }),
    };
};
