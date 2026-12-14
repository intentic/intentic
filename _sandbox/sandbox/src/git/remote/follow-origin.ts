import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import { type Periodic, startPeriodic } from "@intentic/base/async";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Services } from "../../composition.js";
import type { ActionResult } from "../changes/changes-commits.js";
import { upstreamOf } from "../ops/branches.js";
import { operationInProgress } from "../ops/operation.js";
import { fetchTracked, type FollowOutcome, followTracked } from "./follow-upstream.js";
import { trackedBranch } from "./remote.js";
import { gitFailureReason } from "../git.js";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { currentRepos } from "../../workspace/watch/repo-watch.js";
import { createFailureTracker } from "../../retry/failure-backoff.js";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import { whileHolds, type WhileHolds } from "../../seams/gates/while-holds.js";

/* MAIN FOLLOWS ITS REMOTE. Every workspace repo on a branch that tracks one is fetched on a clock, and what arrived is
   brought into the main tree while it is quiet: fast-forwarded when the branch has nothing of its own, else merged
   (follow-upstream.ts). Another writer's push (a second sandbox, CI's fix agent, a colleague) then reaches
   main within minutes instead of at the owner's next pull, and an agent whose work clashes with it meets the clash in
   its own worktree, at its own land, where it knows why it wrote what it wrote.

   Nothing here can leave the main tree mid-merge: a conflict, an uncommitted file in the way, or a git operation in
   progress skips the repo until the next round, and says so once. It never runs under a turn working in the main tree
   (whose files would move beneath it), and takes the repo's lock, so it queues with lands and commits rather than
   racing them. `followOrigin` off, nothing is fetched; a hands-off sandbox reads it as on (sandbox-mode.ts followsOrigin).
   What each round met goes to the backup engine (`onRound`), which shows a clash as a problem and sends what a merge
   left ahead of the remote.

   The clock runs only while there is something to follow: the setting on, and a workspace repo with a remote. Whatever
   can change either (a repo cloned or removed, a remote added, the setting switched) is told by its event (`changes`),
   so a sandbox with no remote to follow wakes for none. */

const TICK_MS = 2 * 60_000;
// Behind boot's own restores and resumes.
const WARMUP_MS = 60_000;
// A remote that cannot be reached is asked again after a wait that doubles from one round to this; a success resets it.
const FETCH_BACKOFF_MAX_MS = 60 * 60_000;

export type RepoFollowOutcome =
    | FollowOutcome
    | { readonly status: "untracked" }
    | { readonly status: "fetch-failed"; readonly reason: string }
    // Git itself failed somewhere a refusal was not expected (a missing object, a locked ref).
    | { readonly status: "error"; readonly reason: string }
    // Left for the next round: a turn working in the main tree, a land or commit holding the repo, a merge, rebase
    // or cherry-pick the owner has open, or a remote that failed to fetch and is waiting out its backoff.
    | { readonly status: "deferred"; readonly why: "main-tree-turn" | "repo-busy" | "operation" | "backoff" };

export interface RepoFollow {
    readonly repo: string;
    readonly outcome: RepoFollowOutcome;
}

export interface OriginFollowDeps {
    readonly workspace: { readonly root: string };
    readonly enabled: () => Promise<boolean>;
    // A turn running in the main tree right now, whose files must not move under it.
    readonly mainTreeBusy: () => boolean;
    readonly agentWorktrees: Pick<Services["agentWorktrees"], "withRepoLock" | "repoBusy">;
    readonly history: Pick<Services["history"], "snapshot" | "notifyUserWrite">;
    readonly logger: Logger;
    readonly git?: GitRunner;
    readonly fetch?: (dir: string, remote: string, gitEnv: Readonly<Record<string, string>>) => Promise<ActionResult>;
    // What the fetches run with: the credential gateway's git rewrites (capabilities/broker/daemon-git-env.ts), read once a
    // round. Absent, none.
    readonly gitEnv?: () => Promise<Record<string, string>>;
    // Calls its listener on whatever may change what there is to follow: a repo made or removed, a remote added or
    // repointed, the setting switched; answers the stop. Absent, what `start` found stands.
    readonly changes?: (listener: () => void) => () => void;
    // Hears every round's outcomes once it is over: the backup engine (backup/backup-status.ts `followed`) reads a clash as a
    // problem, a merge in as the moment to send, and a fetch refused for its credential as an account to connect.
    readonly onRound?: (results: readonly RepoFollow[]) => void;
}

export interface OriginFollow {
    readonly start: () => void;
    readonly stop: () => void;
    // One pass over every repo now; a pass already running is joined, not doubled.
    readonly round: () => Promise<readonly RepoFollow[]>;
}

const moved = (outcome: RepoFollowOutcome): boolean => outcome.status === "fast-forwarded" || outcome.status === "merged";

// Whether a repo names any remote, read off its config file so asking spawns nothing: a repo without one has no branch
// tracking a remote, and a round would fetch nothing for it.
const REMOTE_SECTION = /^\s*\[remote\s+"/mu;
const hasRemote = async (dir: string): Promise<boolean> => {
    const gitDir = await gitDirOf(dir);
    if (gitDir === undefined) {
        return false;
    }
    // allow(silent-catch): a config that cannot be read names no remote; the next change asks again.
    const config = await readFile(join(await commonDirOf(gitDir), "config"), "utf8").catch(() => "");
    return REMOTE_SECTION.test(config);
};

// Whether a round would have anything to fetch: the setting on, and some workspace repo with a remote.
const anyToFollow = async (deps: OriginFollowDeps): Promise<boolean> => {
    if (!(await deps.enabled())) {
        return false;
    }
    const repos = await currentRepos(deps.workspace.root);
    const remotes = await Promise.all(repos.map((repo) => hasRemote(join(deps.workspace.root, repo))));
    return remotes.includes(true);
};

// What is worth a log line once: the same conflict every two minutes is one piece of news, not thirty. A failed fetch
// is told by the fetch tracker below instead.
const newsOf = (outcome: RepoFollowOutcome): string | undefined => {
    switch (outcome.status) {
        case "conflicted":
            return `conflicted:${outcome.paths.join(",")}`;
        case "refused":
            return `refused:${outcome.reason}`;
        case "error":
            return `${outcome.status}:${outcome.reason}`;
        default:
            return undefined;
    }
};

// What the rounds say in the log. An unreachable github.com failed every repo's fetch every round, and a flapping one
// wrote a line per repo per flap (128 in a week): each repo's fetch backs off while it fails, its reason is said once per
// outage and its recovery once (retry/failure-backoff.ts). Anything else worth saying is said when it changes.
const createFollowReport = (logger: Logger) => {
    const lastNews = new Map<string, string | undefined>();
    const fetches = createFailureTracker({ backoff: { floorMs: TICK_MS, capMs: FETCH_BACKOFF_MAX_MS } });
    return {
        fetchDue: (repo: string): boolean => fetches.due(repo),
        fetched: (repo: string): void => {
            const recovered = fetches.succeeded(repo);
            if (recovered !== undefined) {
                logger.info({ repo, after: recovered.state, repeated: recovered.repeated }, "follow origin: the remote can be fetched again");
            }
        },
        report: (repo: string, outcome: RepoFollowOutcome): void => {
            if (moved(outcome)) {
                logger.info({ repo, outcome }, "follow origin: main tree caught up with its remote");
            }
            if (outcome.status === "fetch-failed") {
                const verdict = fetches.failed(repo, outcome.reason);
                if (verdict.log) {
                    logger.warn({ repo, outcome, retryAt: new Date(verdict.retryAt ?? Date.now()).toISOString() }, "follow origin: could not catch up with the remote");
                }
                return;
            }
            const news = newsOf(outcome);
            if (news !== undefined && lastNews.get(repo) !== news) {
                logger.warn({ repo, outcome }, "follow origin: could not catch up with the remote");
            }
            // A deferral is no news either way: the next round may still meet the same conflict.
            if (outcome.status !== "deferred") {
                lastNews.set(repo, news);
            }
        },
    };
};

// The rounds on their clock, behind boot's own work; answers the stop.
const startClock = (round: () => Promise<readonly RepoFollow[]>): (() => void) => {
    // allow(product-polling): a remote announces no push to this sandbox; fetched on a clock, backing off a remote that fails, only while the setting is on and a repo has a remote
    const loop: Periodic = startPeriodic({
        warmupMs: WARMUP_MS,
        everyMs: TICK_MS,
        run: async () => {
            await round();
        },
    });
    return () => loop.dispose();
};

export const createOriginFollow = (deps: OriginFollowDeps): OriginFollow => {
    const git = deps.git ?? defaultGit;
    const fetch = deps.fetch ?? fetchTracked;
    const told = createFollowReport(deps.logger);

    const followOne = async (repo: string, gitEnv: Readonly<Record<string, string>>): Promise<RepoFollowOutcome> => {
        const dir = join(deps.workspace.root, repo);
        const tracked = await trackedBranch(dir, git);
        if (tracked === undefined) {
            return { status: "untracked" };
        }
        if (!told.fetchDue(repo)) {
            return { status: "deferred", why: "backoff" };
        }
        const fetched = await fetch(dir, tracked.remote, gitEnv);
        if (!fetched.ok) {
            return { status: "fetch-failed", reason: fetched.reason };
        }
        told.fetched(repo);
        // Read before queueing on the lock, so a repo with nothing new never waits behind a land.
        const { ahead, behind } = await upstreamOf(dir, tracked.branch, git);
        if (behind === 0) {
            return { status: "current", ahead };
        }
        if (deps.mainTreeBusy()) {
            return { status: "deferred", why: "main-tree-turn" };
        }
        if (deps.agentWorktrees.repoBusy(repo)) {
            return { status: "deferred", why: "repo-busy" };
        }
        return deps.agentWorktrees.withRepoLock(repo, async (): Promise<RepoFollowOutcome> => {
            // Asked again under the lock: a turn may have started in the main tree while this one waited.
            if (deps.mainTreeBusy()) {
                return { status: "deferred", why: "main-tree-turn" };
            }
            if ((await operationInProgress(dir)) !== undefined) {
                return { status: "deferred", why: "operation" };
            }
            // Re-read: the branch checked out, or what it tracks, may have changed since the fetch.
            const current = await trackedBranch(dir, git);
            if (current === undefined) {
                return { status: "untracked" };
            }
            return followTracked(
                dir,
                current,
                {
                    author: AGENT_GIT_AUTHOR,
                    beforeMove: async () => {
                        await deps.history.snapshot("user", `before following ${current.upstream} in ${repo}`);
                    },
                },
                git,
            );
        });
    };

    const pass = async (): Promise<readonly RepoFollow[]> => {
        if (!(await deps.enabled())) {
            return [];
        }
        const repos = await discoverRepos(deps.workspace.root);
        const gitEnv = (await deps.gitEnv?.()) ?? {};
        const results = await Promise.all(
            repos.map(async (repo): Promise<RepoFollow> => {
                try {
                    return { repo, outcome: await followOne(repo, gitEnv) };
                } catch (cause) {
                    return { repo, outcome: { status: "error", reason: gitFailureReason(cause, "git failed") } };
                }
            }),
        );
        for (const { repo, outcome } of results) {
            told.report(repo, outcome);
        }
        if (results.some(({ outcome }) => moved(outcome))) {
            // Pulled files are the owner's side of history, as a Pull press makes them.
            deps.history.notifyUserWrite();
        }
        deps.onRound?.(results);
        return results;
    };

    let running: Promise<readonly RepoFollow[]> | undefined;
    const round = (): Promise<readonly RepoFollow[]> => {
        running ??= pass()
            .catch((cause: unknown) => {
                deps.logger.warn({ err: cause }, "follow origin: round failed");
                return [];
            })
            .finally(() => (running = undefined));
        return running;
    };

    let gate: WhileHolds | undefined;
    let unsubscribe: (() => void) | undefined;
    return {
        start: () => {
            gate ??= whileHolds(
                () => anyToFollow(deps),
                () => startClock(round),
                (error) => deps.logger.warn({ err: error }, "follow origin: could not tell whether a repo has a remote to follow"),
            );
            unsubscribe ??= deps.changes?.(() => void gate?.recheck());
        },
        stop: () => {
            unsubscribe?.();
            unsubscribe = undefined;
            gate?.stop();
            gate = undefined;
        },
        round,
    };
};
