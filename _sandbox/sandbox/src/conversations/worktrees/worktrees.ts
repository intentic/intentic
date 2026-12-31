import { lstat, mkdir, readdir, realpath, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathExists, pathPresence } from "@intentic/base/fs";
import { currentGitCaller, defaultGit, gitCallerWith, type GitRunner, withGitCaller } from "@intentic/base/git";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Logger } from "pino";
import { checkedOutBranch, commonDirOf, gitDirOf, headBranchIn } from "../../store/git/git-dir.js";
import { headShaFromFiles, refShaFromFiles } from "../../store/git/head-files.js";
import { checkoutStatus, isClean } from "../../git/changes/checkout-status.js";
import { commitWorktreeRemainder } from "../../git/remote/root-repo.js";
import { convergeJoinedRepo } from "../../git/remote/repo-git-dirs.js";
import { bornIfEmpty } from "../../git/remote/first-commit.js";
import { adoptSubmodules } from "../../git/gitlinks/adopt-submodule.js";
import { dropSubmoduleRefs } from "../../git/gitlinks/submodule-store.js";
import { mainLineRev } from "../../git/main-line-tip.js";
import { reserveCompositionSpace, selectedComposition } from "./composition-space.js";
import { readHistorySpace } from "../../system/resources/storage/checkout-admission.js";
import type { HistorySpace } from "../../system/resources/storage/checkout-space.js";
import type { PerfTracker } from "../../system/resources/perf.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { finishCheckout, isLockedByAdding, isUnfinished, releaseGoneCheckouts } from "../../workspace/layout/unfinished-checkout.js";
import { adminFor, freshAdminFor, hasStaleWorktree, healSharedCheckoutLinks, type LinkHeal, linkOne } from "../../workspace/layout/worktree-links.js";
import type { WorkspacePaths } from "../../workspace/workspace.js";
import { branchSha, dropAgentRef, liveBranchExists, parkAgentRefs, unparkAgentRef } from "../../git/agent-refs.js";
import { withConversationTrailer } from "../../git-identity.js";
import { claudeStoreOf, type StoreOwner } from "../../sessions/session-store.js";
import { mirroredDirs, overlaysDir, PACKAGE_STORE, type TurnIsolation } from "./isolation.js";
import { coneForScope } from "./worktree-cone.js";
import { addWorktree } from "./lifecycle/checkout-aside.js";
import { placeWorktreeShared } from "./lifecycle/shared-checkout.js";
import { mirrorLinks } from "./mirror-links.js";
import { createRepoLock, type RepoLockMode } from "../../store/git/repo-lock.js";
import { keepLocalFiles } from "./lifecycle/local-files.js";
import { isVacant, refillCheckout } from "./lifecycle/rebuilt-checkout.js";
import { createCheckoutFills, type Fill } from "./lifecycle/checkout-fills.js";
import { createSpareCheckouts, type SpareCheckoutsDeps } from "./lifecycle/spare-checkouts.js";
import { keepSubmodules, settleSubmodules, type SubmodulePlace } from "./lifecycle/submodules.js";
import { includeIntoCheckout } from "./lifecycle/worktree-include.js";
import { type HookPlace, runArchiveHooks, runSetupHooks } from "./lifecycle/checkout-hooks.js";
import { uncoverRepos, viewIsLive } from "./siblings/live-views.js";
import { recordedSiblings, recordSiblings } from "./siblings/sibling-repos.js";
import { holdsWork } from "./outside-checkout.js";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";

// A conversation's isolated checkout: one git worktree per workspace repo it carries, root at <worktreesRoot>/<id>/, nested repos
// at <id>/<repo>/, mirroring the /work layout. Worktrees live on /history: they survive container rebuilds and stay
// outside the /work tree walk, watcher, search and history scopes; object stores stay shared.
// It carries every repo, the ones it was narrowed to, or the ones it works in so far (siblings/sibling-repos.ts).
// Repos an agent clones inside its own worktree are outside diff and land.

export interface ConversationWorktree {
    // The agent's cwd for isolated turns: the root repo's worktree dir.
    readonly cwd: string;
    // The conversation's OWN ref, always `agent/<id>`: its identity, what a runner syncs and what land reads. Not a
    // claim about what any checkout currently stands on — `elsewhere` is that.
    readonly branch: string;
    // Each repo's full sha on the main line, updated by the pre-turn rebase (conversations/sync.ts); not the start.
    readonly repos: readonly { repo: string; base: string }[];
    // The fence this checkout was cut to, as folders; what the turn's sandbox is built from (isolation.ts). Absent for a
    // conversation that may see the whole workspace.
    readonly fence: Fence;
    // Repos whose checkout is standing somewhere other than `branch`, with what it stands on (absent = detached HEAD).
    // Never moved back: a turn that cut a branch of its own, or was asked to work on one, is doing real work there, and
    // yanking its checkout back would take that work's context away. What it commits there is carried onto `branch` at
    // each turn's close instead (stray-work.ts). Empty is the ordinary case.
    readonly elsewhere: readonly { readonly repo: string; readonly branch?: string }[];
}

export interface AgentWorktrees {
    readonly conversationDir: (id: string) => string;
    readonly worktreeDir: (id: string, repo: string) => string;
    readonly mainDir: (repo: string) => string;
    // The conversation's runtime session store, wherever the fence it was born with puts it (sessions/session-store.ts).
    readonly sessionStore: (entry: StoreOwner | undefined) => Promise<string>;
    // What stands of a conversation's checkout, for a sweep deciding whether it ended: on disk (`present`); off disk
    // with `agent/<id>` still in root, live or parked, so the next ensure re-attaches it (`restorable`); off disk with
    // nothing to restore it from (`gone`). `unknown` when either probe failed rather than answered: only ENOENT reads
    // as off disk, since EACCES, EIO or ENOTDIR say nothing about whether the checkout is there.
    readonly presence: (id: string) => Promise<"present" | "restorable" | "gone" | "unknown">;
    // Every conversation whose checkout is on disk, from one listing, for a sweep over all of them.
    readonly onDisk: () => Promise<ReadonlySet<string>>;
    // Is this repo's checkout on disk AND still on `agent/<id>`; `archivedAt` cannot answer it since a restored agent's
    // checkout stays retired until the next ensure().
    // Diff, fileDiff and land branch on this: the checkout when present, branch refs when not. A checkout the turn moved
    // to a branch of its own counts as retired, or those three would read someone else's tip as this conversation's
    // work — which is how a land came to apply nothing while the review still listed files. Its work reaches the branch
    // refs by the turn's carry (stray-work.ts), and sync leaves such a checkout alone. So does one a restart cut off, until
    // the next ensure finishes it (workspace/layout/unfinished-checkout.ts).
    readonly attached: (id: string, repo: string) => Promise<boolean>;
    // Which of a conversation's checkouts are standing somewhere other than `agent/<id>`, and on what. One reading for
    // every caller that reports drift, so the invariant and the review cannot describe the same tree differently.
    readonly elsewhere: (id: string, repos: readonly { readonly repo: string }[]) => Promise<ConversationWorktree["elsewhere"]>;
    // The current full HEAD of every repository a new conversation would span.
    // A workflow captures this once and hands it to every candidate so a fan-out sees one snapshot, not several moving
    // workspaces.
    readonly snapshot: () => Promise<ConversationWorktree["repos"]>;
    // Creates the composition on first use (recorded = []), optionally pinned to a caller-owned snapshot; otherwise repairs it to `selection`.
    readonly ensure: (
        id: string,
        recorded: readonly { repo: string; base: string }[],
        base?: readonly { repo: string; base: string }[],
        // Whether the turn enters a namespace (mirror form follows); absent means the container's own answer.
        namespaced?: boolean,
        // Which repos the conversation carries (role card's `context`); absent means every live repo.
        // - a named repo not yet recorded joins (fresh checkout, or its parked branch back)
        // - a recorded repo not named here leaves (remainder committed onto agent/<id>, branch parked)
        // - a name with no live repository is ignored
        selection?: readonly string[],
        // The conversation's own fence, as workspace-relative folders; absent means the whole tree.
        // Narrows the composition to the repositories it reaches, and cuts each of those to a sparse checkout, so the
        // fence is enforced by ABSENCE rather than by a tool hook a shell can compute its way around.
        fence?: Fence,
        // Whether the checkout's builds run here; false for a runner's mirror, so only its files are priced against this
        // sandbox's disk (composition-space.ts). Absent means they do.
        buildsHere?: boolean,
        admissionOwner?: string | null,
        checkoutPaths?: readonly string[],
        // What the turn works in: then only these, the root, every recorded repo, a repo pinned off the main line by
        // `base` and one whose folder already holds work are checked out, and the rest are read from the main checkout
        // (siblings/sibling-repos.ts). Asked again with more, it checks those out too, a running turn's view included.
        // Absent means every live repo, as does a turn with no namespace to keep the rest read-only in, or a narrowed one.
        targets?: readonly string[],
    ) => Promise<ConversationWorktree>;
    // Tear down: worktree remove before the ref (git refuses to delete a checked-out branch), then the dir.
    readonly remove: (id: string, recorded: readonly { repo: string; base: string }[]) => Promise<void>;
    // Retires the checkout, keeps the commits: everything held is committed onto agent/<id> first (same author as
    // land).
    // The branch then leaves refs/heads/ for the parked shelf (conversations/agent-refs.ts); ensure() restores from it later.
    readonly retire: (id: string, recorded: readonly { repo: string; base: string }[], title: string | undefined) => Promise<void>;
    // Gets a deleted repo's checkout out of a conversation (disk half of dropping it, conversations/registry/vanished/vanished-repos.ts); not a
    // worktree remove since no repo remains to run one in.
    // Left alone, its untracked-by-exclude tree would be swept onto the agent's branch by the next `add -A`; moved to
    // trash rather than deleted, like the git dir that went with it.
    readonly reapRepoCheckout: (id: string, repo: string) => Promise<void>;
    // Boot sweep: prunes worktree admin and parks off-board branches. Deletes nothing no conversation record names: a
    // discard or purge removes its checkout, overlay and refs before its rows, so an unnamed one is data this store never
    // held. The id sets are callbacks re-read at each decision since this runs detached behind boot.
    readonly prune: (knownIds: () => readonly string[], archivedIds: () => readonly string[]) => Promise<void>;
    // Serialize git ops that touch a repo's shared worktree admin area / main index (create/remove/land). Exclusive
    // unless `mode` says it is one of the two kinds that may run side by side (repo-lock.ts).
    readonly withRepoLock: <T>(repo: string, task: () => Promise<T>, mode?: RepoLockMode) => Promise<T>;
    // Whether that chain is held or queued on right now; a read that would otherwise wait behind a land asks this.
    readonly repoBusy: (repo: string) => boolean;
    // Brings each checkout of these repos that still stands on disk back to being one of its repository's own worktrees
    // (a turn that deleted its `.git` pointer or ran `git init` over it), and answers the repos it could not. Every git
    // command a sync or a land runs assumes the checkout shares main's objects; asked first, so a broken one stops with
    // a plain reason instead of a raw `bad object`. Takes each repo's lock itself.
    readonly relink: (id: string, repos: readonly { readonly repo: string }[]) => Promise<readonly string[]>;
    // Undoes a shared checkout's hijack by a worktree record (workspace/layout/worktree-links.ts) in these repos, each
    // under its lock, and answers what it changed. Asked before a land waits on a shared checkout off its main line.
    readonly healShared: (repos: readonly string[]) => Promise<readonly LinkHeal[]>;
    // A checkout's submodules filled and brought to the commits its branch records (lifecycle/submodules.ts), as every ensure
    // does; asked again once a sync has moved the branch. Never throws.
    readonly settleSubmodules: (id: string, repo: string) => Promise<void>;
    // What it takes to put a submodule into a checkout of the repo or take one out: the main one, or a conversation's.
    readonly submodulesAt: (checkout: string, repo: string, id: string | undefined) => SubmodulePlace;
    // Removes the spare checkouts kept for conversations to come (lifecycle/spare-checkouts.ts), for a disk that is short;
    // answers how many there were.
    readonly giveBackSpares: () => Promise<number>;
}

// Root first or root last, then everything else concurrently: root's checkout creates the dir nested worktrees mount
// into, so it can't run beside them.
// `direction` picks the end: build needs the parent first, teardown needs it last or nested `worktree remove`s find
// their dir already gone.
const eachRepo = async <T extends { readonly repo: string }>(
    repos: readonly T[],
    direction: "root-first" | "root-last",
    task: (repo: string, entry: T) => Promise<void>,
): Promise<void> => {
    const together = (wanted: boolean): Promise<unknown> =>
        Promise.all(repos.filter(({ repo }) => (repo === "root") === wanted).map((entry) => task(entry.repo, entry)));
    if (direction === "root-first") {
        await together(true);
    }
    await together(false);
    if (direction === "root-last") {
        await together(true);
    }
};

// What a checkout is narrowed to: the conversation's fence, and the scope a subagent was opened with.
interface Cut {
    readonly fence: Fence;
    readonly scope: Fence;
}

// AgentWorktrees.presence: the disk first, then root's ref only once the disk has answered ENOENT; a failure of either
// answers unknown rather than guessing.
const presenceOf = async (
    checkout: string,
    main: string,
    id: string,
    git: GitRunner,
    logger: Logger,
): Promise<"present" | "restorable" | "gone" | "unknown"> => {
    const disk = await pathPresence(checkout);
    if (disk !== "absent") {
        return disk;
    }
    try {
        return (await branchSha(main, `agent/${id}`, git)) === undefined ? "gone" : "restorable";
    } catch (error) {
        logger.warn({ err: error, id }, "agents: could not read whether a conversation's branch survives");
        return "unknown";
    }
};

export const createAgentWorktrees = (
    options: {
        readonly workspace: WorkspacePaths;
        readonly worktreesRoot: string;
        readonly historyRoot: string;
        readonly isolation: TurnIsolation;
        readonly logger: Logger;
        readonly perf: PerfTracker;
        readonly historySpace?: () => Promise<HistorySpace>;
        // The profile's relocateGitDirs trait: a repo that joins after boot has its in-tree git dir moved off the
        // workspace root before its first checkout, as boot moves every repo's. Never in a local daemon's own folder.
        readonly relocateGitDirs?: () => boolean;
        // Whether a spare of each repository conversations start in is kept for the next one, from the boot sweep on
        // (lifecycle/spare-checkouts.ts). Absent means none is.
        readonly spares?: { readonly kept: () => boolean } & Pick<SpareCheckoutsDeps, "busy" | "waits">;
    },
    git: GitRunner = defaultGit,
): AgentWorktrees => {
    const { workspace, worktreesRoot, historyRoot, isolation, logger, perf } = options;

    const { removedLink, excludeMirrors, secureLinks } = mirrorLinks(git, logger);
    const conversationDir = (id: string): string => join(worktreesRoot, id);
    // Dependency overlays (isolation.ts) live outside the checkout; every teardown path below must drop both.
    // They hold only what a turn wrote over the main tree's node_modules: disk space, never work worth keeping.
    const overlaysFor = (id: string): string => overlaysDir(historyRoot, id);
    const worktreeDir = (id: string, repo: string): string => (repo === "root" ? conversationDir(id) : join(conversationDir(id), repo));
    const mainDir = (repo: string): string => (repo === "root" ? workspace.root : join(workspace.root, repo));
    const hookPlaces = (id: string, repos: readonly { readonly repo: string }[]): HookPlace[] =>
        repos.map(({ repo }) => ({ checkout: worktreeDir(id, repo), main: mainDir(repo), repo, id, historyRoot, logger }));

    // Per-repo op chains: worktree add/remove and land touch the repo's admin area and, for land, the main index.
    const repoLock = createRepoLock();
    // Wait and hold are measured separately: a slow git op (hold) and one queued behind another repo's lock (wait) are
    // different problems.
    // `depth` is what was already ahead of it in the queue, so a line reads "waited 3.2s behind 2 tasks".
    // The git it runs is counted under who took it, `<taker> › lock`: under the span's own name it hid every taker.
    const withRepoLock = <T>(repo: string, task: () => Promise<T>, mode: RepoLockMode = "exclusive"): Promise<T> => {
        const held = gitCallerWith(currentGitCaller(), "lock");
        const depth = repoLock.depth(repo);
        const from = process.hrtime.bigint();
        return repoLock.run(repo, mode, async (): Promise<T> => {
            perf.record("git.lock.wait", Number(process.hrtime.bigint() - from) / 1e6, { repo, depth, mode });
            return await perf.track("git.lock.hold", { repo, mode }, () => withGitCaller(held, task));
        });
    };

    const fills = createCheckoutFills();
    // `task` under the repo's lock, then, with the lock let go, whatever checkout it placed there written out: `leave`
    // hands over what writes it (checkout-fills.ts). Fails as either does.
    const placing = async <T>(id: string, repo: string, task: (leave: (fill: Fill) => void) => Promise<T>): Promise<T> => {
        const caller = gitCallerWith(currentGitCaller(), "fill");
        let filled: Promise<void> | undefined;
        const answer = await withRepoLock(repo, () =>
            task((fill) => {
                filled = fills.start(repo, worktreeDir(id, repo), () => perf.track("git.checkout.fill", { repo }, () => withGitCaller(caller, fill)));
            }),
        );
        await filled;
        return answer;
    };

    // What HEAD or a full ref name resolves to, undefined when nothing: exit 1 is `-q --verify`'s own "no such thing".
    // Any other failure throws, since a git that could not run has said nothing about the name. Off the ref files where
    // they hold it (store/git/head-files.ts): composing a new conversation asks four names of every repository.
    const verifiedSha = async (dir: string, name: string): Promise<string | undefined> => {
        const onFile = git === defaultGit ? (name === "HEAD" ? headShaFromFiles(dir) : refShaFromFiles(dir, name)) : undefined;
        // allow(silent-catch): a file this cannot read is git's to read.
        const held = await onFile?.catch(() => undefined);
        if (held !== undefined) {
            return held;
        }
        try {
            return (await git(dir, ["rev-parse", "-q", "--verify", name])).stdout.trim();
        } catch (error) {
            if ((error as { code?: unknown }).code === 1) {
                return undefined;
            }
            throw error;
        }
    };

    // Main's line for a new composition (main-line-tip.ts), undefined to leave the repo out: an unborn HEAD has nothing
    // to branch from, and a repo git cannot read (a `.git` pointer to nothing) must not stop the rest of the workspace's.
    // An unborn repo with nothing in its folder (a clone of an empty remote) is first given an empty commit to branch
    // from (first-commit.ts), so it joins rather than waiting on the owner to commit by hand.
    const composableHead = async (repo: string): Promise<string | undefined> => {
        try {
            const read = async (): Promise<string | undefined> => verifiedSha(mainDir(repo), await mainLineRev(mainDir(repo), git));
            const head = (await read()) ?? (repo !== "root" && (await bornIfEmpty(mainDir(repo), repo, git)) ? await read() : undefined);
            if (head === undefined) {
                logger.warn({ repo }, "agents: unborn HEAD, repo excluded from worktree composition");
            }
            return head;
        } catch (error) {
            logger.warn({ err: error, repo }, "agents: repo unreadable, excluded from worktree composition");
            return undefined;
        }
    };

    const spares = createSpareCheckouts({
        ...options.spares,
        historyRoot,
        mainDir,
        head: async (repo) => verifiedSha(mainDir(repo), await mainLineRev(mainDir(repo), git)),
        writing: fills.writing,
        git,
        logger,
        perf,
        space: options.historySpace,
    });
    // The disk as a start is let onto it: a spare's room is the start's own, whether it takes it or the disk has it back.
    const spaceForStart = async (): Promise<HistorySpace> => {
        const space = await (options.historySpace ?? (() => readHistorySpace(historyRoot)))();
        return { ...space, freeBytes: space.freeBytes + spares.bytes() };
    };

    const branchExists = (dir: string, branch: string): Promise<boolean> => liveBranchExists(dir, branch, git);

    // Which of a composition's checkouts are standing off `agent/<id>`, in composition order. Two small file reads per
    // repo, so a turn's opening pays nothing measurable for an answer it would otherwise never get.
    const elsewhereIn = async (id: string, repos: readonly { repo: string }[]): Promise<ConversationWorktree["elsewhere"]> => {
        const own = `agent/${id}`;
        const standing = await Promise.all(
            repos.map(async ({ repo }) => {
                const gitDir = await gitDirOf(worktreeDir(id, repo));
                // No checkout at all is retired, not strayed: nothing stands anywhere for this to report.
                if (gitDir === undefined) {
                    return undefined;
                }
                const branch = await headBranchIn(gitDir);
                return branch === own ? undefined : { repo, ...(branch === undefined ? {} : { branch }) };
            }),
        );
        return standing.filter((entry) => entry !== undefined);
    };

    // The repos a new conversation spans: root plus discovered repos; unborn HEAD is skipped in createOne.
    const liveRepos = async (): Promise<string[]> => ["root", ...(await discoverRepos(workspace.root))];

    // Under the repo's lock at both callers, so none of the daemon's own git runs in the repo while it moves.
    const outOfTree = async (repo: string): Promise<void> =>
        options.relocateGitDirs?.() === true ? convergeJoinedRepo(workspace, historyRoot, logger, repo, git) : undefined;

    // Under the repo's lock, which it leaves the files' writing past (`placing`).
    const createOne = async (
        id: string,
        repo: string,
        leave: (fill: Fill) => void,
        pinned?: string,
        fence?: Fence,
        scope?: Fence,
    ): Promise<{ repo: string; base: string } | undefined> => {
        const main = mainDir(repo);
        await outOfTree(repo);
        const base = pinned ?? (await composableHead(repo));
        if (base === undefined) {
            return undefined;
        }
        const branch = `agent/${id}`;
        const target = worktreeDir(id, repo);
        const cone = coneForScope(fence, scope, repo);
        const standing = await standingOne(id, repo, base);
        const spare = cone === undefined && options.spares?.kept() === true ? (head: string): Promise<boolean> => spares.fill(repo, target, head) : undefined;
        const fill =
            standing === undefined
                ? // A crash between branch creation and checkout leaves the branch without a dir; attach it, don't recreate.
                  await addWorktree(main, target, branch, base, await branchExists(main, branch), { historyRoot, logger, id, repo, target, spare }, cone, git)
                : undefined;
        leave(async () => {
            await fill?.();
            // The ignored files the repository's `.worktreeinclude` names, copied from the main checkout (worktree-include.ts).
            await includeIntoCheckout({ main, target, id, repo, logger }, git, cone);
        });
        // The state dir needs nothing here: tracked slice checks out normally; untracked binds via the namespace.
        return standing ?? { repo, base };
    };

    // Whether the conversation's branch stands on refs/heads/ now. One still parked is never built over: `worktree add`
    // would stand on it detached, `-b` would fork a fresh branch beside it, and the next park would shelve that instead.
    const unparked = async (id: string, repo: string): Promise<boolean> => {
        try {
            await unparkAgentRef(mainDir(repo), `agent/${id}`, git);
            return true;
        } catch (error) {
            logger.warn({ err: error, id, repo }, "agents: branch unpark failed, its checkout waits for the next ensure");
            return false;
        }
    };

    // Drops a checkout from its repo's admin area; a dir already gone leaves only a stale admin entry, which prune drops.
    const removeCheckout = async (main: string, target: string): Promise<void> => {
        try {
            // Twice for one its own making left locked; a lock a person set still refuses.
            await git(main, ["worktree", "remove", "--force", ...((await isLockedByAdding(target)) ? ["--force"] : []), target]);
        } catch (error) {
            if (await pathExists(target)) {
                logger.warn({ err: error, target }, "agents: worktree remove failed, the checkout is still on disk");
            }
            try {
                await git(main, ["worktree", "prune"]);
            } catch (pruneError) {
                logger.warn({ err: pruneError, main }, "agents: worktree prune failed");
            }
        }
    };

    // The common dir, symlinks resolved, behind a checkout's `.git`; undefined when nothing resolves.
    const commonOf = async (checkout: string): Promise<string | undefined> => {
        const gitDir = await gitDirOf(checkout);
        if (gitDir === undefined) {
            return undefined;
        }
        const common = await commonDirOf(gitDir);
        return realpath(common).catch(() => common);
    };

    // Whether the checkout is still one of its repository's worktrees: its `.git` reaches main's own object store. A
    // standalone repo (`git init` over the pointer) or a pointer to another repository shares no objects with main,
    // so every range a sync or land names is `bad object` there. File reads only: asked before every sync and land.
    const linked = async (id: string, repo: string): Promise<boolean> => {
        const own = await commonOf(worktreeDir(id, repo));
        return own !== undefined && own === (await commonOf(mainDir(repo)));
    };

    // Re-links a checkout whose `.git` is missing or no longer reaches main: the agent's files stay exactly where they
    // are, whatever stands at `.git` moves to the trash (never deleted: a standalone repo may hold commits someone
    // wants), and a pointer onto `agent/<id>` takes its place. The index is rebuilt from the branch, so what the turn
    // changed reads as uncommitted edits the next commit takes; where none of the branch's files stands there is nothing
    // the turn changed, and they are written out instead (rebuilt-checkout.ts). Nothing is moved unless the new pointer
    // is already in hand, so a refusal leaves the checkout as it found it. Answers whether the checkout is linked afterwards.
    const relinkOne = async (id: string, repo: string): Promise<boolean> => {
        const main = mainDir(repo);
        const target = worktreeDir(id, repo);
        const branch = `agent/${id}`;
        try {
            if (!(await branchExists(main, branch))) {
                logger.warn({ id, repo }, "agents: checkout lost its link and its branch is gone, left as it is");
                return false;
            }
            const admin = await adminFor(main, target);
            const fresh = admin === undefined ? await freshAdminFor(main, target, branch, git) : undefined;
            const stray = join(target, ".git");
            if ((await lstat(stray).catch(undefinedIfMissing)) !== undefined) {
                const trashed = join(historyRoot, "trash", `${encodeURIComponent(repo)}-${id}-git-${Date.now()}`);
                await mkdir(dirname(trashed), { recursive: true });
                await rename(stray, trashed);
                logger.warn({ id, repo, trashed }, "agents: a checkout's .git no longer reached its repository, moved to trash");
            }
            if (fresh === undefined) {
                await writeFile(stray, `gitdir: ${admin}\n`, { flag: "wx" }); // wx: a link the agent put back at .git fails, never redirects
            } else {
                // This one pair and nothing else: `git worktree repair` would also rewrite every checkout any other admin
                // names, and one naming the shared checkout hijacked it (workspace/layout/worktree-links.ts).
                await linkOne(fresh, target, [workspace.root, main]);
                // Mixed reset: the index follows the branch, the working tree (the agent's files) is not touched.
                await git(target, ["reset", "-q"]);
            }
            const refilled = await refillCheckout(target, git).catch(async (error: unknown) => {
                // Unlinked again: linked without its files, the next commit would record every one as deleted.
                await rm(stray, { force: true });
                throw error;
            });
            if (refilled) {
                logger.warn({ id, repo }, "agents: a re-linked checkout held none of its files, written out from its branch");
            }
        } catch (error) {
            logger.warn({ err: error, id, repo }, "agents: could not re-link a checkout to its repository");
        }
        return linked(id, repo);
    };

    // Whether a linked checkout stands whole, one a restart cut off finished first; not where it is gone meanwhile. Throws
    // when it cannot be finished: a turn in it would take what is missing for deleted.
    const finishedOne = async (id: string, repo: string): Promise<boolean> => {
        const target = worktreeDir(id, repo);
        if (await isUnfinished(target)) {
            // Parked where the retire of it was cut off too; finishing says so where it cannot be brought back.
            await unparked(id, repo);
        }
        const outcome = await finishCheckout(target, git);
        if (outcome !== "whole") {
            logger.warn({ id, repo, outcome }, "agents: a restart had cut this checkout off");
        }
        return outcome !== "gone";
    };

    // Checkouts on their way off the disk, from before their repo's lock is asked for.
    const departing = new Set<string>();
    // `task`, which takes the checkout away, under the repo's lock and once its files are written.
    const takingAway = async (id: string, repo: string, task: () => Promise<void>): Promise<void> => {
        const target = worktreeDir(id, repo);
        departing.add(target);
        try {
            await withRepoLock(repo, async () => {
                await fills.settled(target);
                await task();
            });
        } finally {
            departing.delete(target);
        }
    };

    // Whether a checkout needs nothing of repairOne, told by a few file reads with no lock taken (2026-12-29): the state
    // nearly every turn after a conversation's first finds each of its repos in, and each turn used to wait out whatever
    // held one of them, a land or another conversation's checkout. One that is being written or taken away, or whose repo
    // still has its git dir in its folder, is repairOne's to judge under the lock.
    const standsWhole = async (id: string, repo: string): Promise<boolean> => {
        const target = worktreeDir(id, repo);
        const settled = repo === "root" || options.relocateGitDirs?.() !== true || (await lstat(join(mainDir(repo), ".git")).catch(undefinedIfMissing))?.isFile() === true;
        return settled && (await linked(id, repo)) && !(await isLockedByAdding(target)) && !departing.has(target);
    };

    const repairOne = async (id: string, repo: string, leave: (fill: Fill) => void): Promise<void> => {
        const target = worktreeDir(id, repo);
        await fills.settled(target);
        // Before the link check: a checkout made over an in-tree git dir reads as linked from the daemon's own view.
        await outOfTree(repo);
        if ((await linked(id, repo)) && (await finishedOne(id, repo))) {
            return;
        }
        // Unparking comes first: `worktree add` on a parked name would check it out detached, losing resumed commits.
        if (!(await unparked(id, repo))) {
            return;
        }
        // Analogous to history's healGitPointer; a deleted worktree dir instead re-attaches from its surviving branch, as
        // does the empty one that checking root out has just made for a submodule.
        if (!(await isVacant(target))) {
            await relinkOne(id, repo);
        } else {
            await releaseGoneCheckouts(mainDir(repo));
            // One --force: without it git refuses a path whose registration outlived its directory. It still refuses a path
            // that is not empty, and a LOCKED registration (that takes -f twice): it never lands on files or overrides a lock.
            const failed = (error: unknown): void => logger.warn({ err: error, repo }, "agents: worktree re-attach failed");
            const fill = await placeWorktreeShared(mainDir(repo), target, ["--force", target, `agent/${id}`], git).catch(failed);
            if (fill !== undefined) {
                leave(() => fill().catch(failed));
            }
        }
    };

    // A worktree checks out only tracked files; one repo's node_modules and build output are mirrored in from the main
    // checkout by symlink (one per dir, same relative path) so imports resolve like /work's. Where overlay mounts are
    // available (isolation.ts) this only creates the empty mount point instead: a mirrored symlink would loop back into
    // /work and share writes; an overlay keeps writes on the turn's layer. Idempotent, safe to re-run on every ensure.
    // Best-effort: a failed link costs that package's tooling, never the turn.
    const linkMirrors = async (id: string, repo: string, namespaced?: boolean): Promise<void> => {
        const main = mainDir(repo);
        const worktree = worktreeDir(id, repo);
        const mirrors = await mirroredDirs(main, worktree, { intoNestedRepos: false });
        // A namespaced turn only needs the mount point (overlay mounts fill it); a cwd-only turn (Codex, ACP, Pi) needs
        // the actual symlink.
        const isolated = (namespaced ?? true) && (await isolation.available());
        await Promise.all(
            mirrors.map(async (rel) => {
                const target = join(worktree, rel);
                // Skip when the package's dir isn't in this branch's checkout.
                if (!(await pathExists(join(worktree, dirname(rel))))) {
                    return;
                }
                // The mirror's form follows the container, not the checkout: worktrees outlive containers, so a
                // checkout can carry the other mode's form and must converge here.
                // A stale symlink would loop back into the worktree from inside a namespace; a stale mount point
                // resolves nothing outside one.
                const entry = await lstat(target).catch(undefinedIfMissing);
                if (isolated) {
                    // A symlink left standing under the mount point would loop back into /work from inside the namespace.
                    if (entry?.isSymbolicLink() && !(await removedLink(target, repo, rel))) {
                        return;
                    }
                    await mkdir(target, { recursive: true }).catch((error: unknown) =>
                        logger.warn({ err: error, repo, mirror: rel }, "agents: mirror mount point failed"),
                    );
                    return;
                }
                if (entry?.isDirectory()) {
                    // rmdir refuses a non-empty dir, so a real install the agent made stays put.
                    // allow(silent-catch): A nonempty install must stay; the symlink attempt below reports any remaining obstruction.
                    await rmdir(target).catch(() => undefined);
                }
                // "junction" on Windows: a dir symlink needs a privilege accounts lack; a junction resolves it
                // unprivileged.
                await symlink(join(main, rel), target, process.platform === "win32" ? "junction" : "dir").catch((error: unknown) => {
                    // EEXIST is the steady state, not a failure: the link, or a real install, is already there.
                    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                        logger.warn({ err: error, repo, mirror: rel }, "agents: mirror link failed");
                    }
                });
            }),
        );
        if (!isolated) {
            await secureLinks(main, worktree, mirrors, repo);
        } else if (repo === "root" && (await pathExists(join(main, PACKAGE_STORE)))) {
            // The namespace binds the main tree's package store at the worktree's root (isolation.ts PACKAGE_STORE);
            // a `git add -A` inside it must not stage the whole store onto the branch.
            await excludeMirrors(main, [PACKAGE_STORE]);
        }
    };

    // Runs once the whole composition is on disk: a nested repo's worktree dir must exist before links land in it.
    // No repo lock: this only touches this conversation's own worktree, so locking would needlessly serialize the
    // fleet.
    const linkComposition = async (id: string, repos: readonly { readonly repo: string }[], namespaced?: boolean): Promise<void> => {
        await Promise.all(repos.map(({ repo }) => linkMirrors(id, repo, namespaced)));
    };

    // Cuts one repo's checkout to the folders the conversation may touch. Cone mode, which git keeps per worktree, so
    // this never reaches the shared tree or another conversation's.
    // Honest about its own edge: cone mode always keeps a repository's ROOT-level files, so a fenced checkout still
    // holds the README and package.json beside the folders it was given. Everything in a directory it was not given
    // is genuinely absent.
    // Not undone anywhere: a conversation's fence is latched at its first turn, so one born unfenced never becomes
    // sparse and one born fenced stays that way. Re-applied every ensure, since the scope a role gives
    // it can change between turns.
    const sparsen = async (id: string, repo: string, fence: Fence, scope: Fence): Promise<void> => {
        const cone = coneForScope(fence, scope, repo);
        if (cone === undefined) {
            return;
        }
        const worktree = worktreeDir(id, repo);
        // Best-effort like the mirrors: a checkout that refuses to narrow is reported and left whole rather than
        // failing the turn, since the sandbox covers every directory the fence does not reach whatever the checkout
        // holds (isolation.ts hiddenIn). Narrowing is what keeps the rest off disk, not what keeps it out of reach.
        await git(worktree, ["sparse-checkout", "set", "--cone", ...cone]).catch((error: unknown) =>
            logger.warn({ err: error, id, repo, cone }, "agents: could not narrow a fenced conversation's checkout"),
        );
    };

    const sparsenComposition = async (id: string, repos: readonly { readonly repo: string }[], fence: Fence, scope: Fence): Promise<void> => {
        if (fence === undefined && scope === undefined) {
            return;
        }
        await Promise.all(repos.map(({ repo }) => sparsen(id, repo, fence, scope)));
    };

    // Root's submodules are repositories of the composition, checked out beside it; every other repo's are its own.
    const submodulesAt = (checkout: string, repo: string, id: string | undefined): SubmodulePlace => ({ checkout, main: mainDir(repo), id, repo, workspaceRoot: workspace.root, historyRoot, logger });
    const submodulesOf = (id: string, repo: string): SubmodulePlace => submodulesAt(worktreeDir(id, repo), repo, id);
    const settleSubmodulesOf = async (id: string, repos: readonly { readonly repo: string }[]): Promise<void> => {
        await Promise.all(repos.filter(({ repo }) => repo !== "root").map(({ repo }) => settleSubmodules(submodulesOf(id, repo), git)));
    };

    // Commits what one checkout still holds onto its branch before the checkout goes (retire pass 1 / a leaving repo's
    // first half, and again under the lock in releaseOne); no repo lock needed since this only touches the agent's own
    // worktree.
    // The status covers staged, unstaged and untracked, but the commit itself happens in commitWorktreeRemainder, not here.
    // `last`: nothing asks after this one before the checkout goes, so git is asked and no kept reading is (git/feed).
    const preserveOne = async (id: string, repo: string, title: string | undefined, last: boolean): Promise<void> => {
        const worktree = worktreeDir(id, repo);
        if (!(await pathExists(join(worktree, ".git")))) {
            return; // Never created, or already retired: nothing to preserve.
        }
        // Repository gone: a worktree's admin dir lives in `<main>/.git/worktrees/<name>`, which a deleted, re-cloned or
        // renamed repo takes with it, and every git command then fails for good. Nothing to commit; the caller still
        // reclaims the dir.
        if ((await gitDirOf(worktree)) === undefined) {
            logger.warn({ id, repo }, "agents: retiring a checkout whose repository is gone, nothing to preserve");
            return;
        }
        // Before the first status, which one a turn just added would fail (git/gitlinks/adopt-submodule.ts).
        await (repo === "root" ? undefined : adoptSubmodules(worktree, git));
        const clean = last
            ? (await git(worktree, ["status", "--porcelain", "-z", "--untracked-files=normal"])).stdout === ""
            : isClean(await checkoutStatus(worktree, git));
        if (clean) {
            return;
        }
        await commitWorktreeRemainder(repo, worktree, withConversationTrailer(`Agent: ${title ?? id}`, id), workspace.root, git);
    };

    // Drops one checkout and parks its branch (retire pass 2 / a leaving repo's second half); under the repo lock,
    // checkout removed before the ref parks since that's what makes it deletable.
    // Preserves again first, under the lock: pass 1 ran without it, and the wait for it can sit behind a land while a
    // kept job or background process is still writing. Without this, `worktree remove --force` takes what landed in
    // that window while the branch claims the work was kept. A failing preserve throws, so nothing is removed. What the
    // branch does not carry, ignored or left out by the capture, is set aside into the trash first (keepLocalFiles), and
    // what was done inside its submodules into main's (keepSubmodules).
    // Best-effort: a ref that fails to park just leaves a branch behind for the next boot sweep to pick up.
    const releaseOne = (id: string, repo: string, title: string | undefined): Promise<void> =>
        takingAway(id, repo, async () => {
            const main = mainDir(repo);
            await preserveOne(id, repo, title, true);
            await (repo === "root" ? undefined : keepSubmodules(submodulesOf(id, repo), git));
            await keepLocalFiles({ worktree: worktreeDir(id, repo), main, historyRoot, id, repo, logger }, git);
            await removeCheckout(main, worktreeDir(id, repo));
            await parkAgentRefs(main, new Set([id]), git).catch((error: unknown) =>
                logger.warn({ err: error, repo, id }, "agents: branch park failed"),
            );
        });

    // A checkout the repo already has: made for this conversation by a call that ended before it was recorded, or was cut
    // off making it. `head` is what a new one would be cut from, which may have moved since.
    const standingOne = async (id: string, repo: string, head: string): Promise<{ repo: string; base: string } | undefined> => {
        const branch = `agent/${id}`;
        await fills.settled(worktreeDir(id, repo));
        if ((await checkedOutBranch(worktreeDir(id, repo))) !== branch || !(await linked(id, repo)) || !(await finishedOne(id, repo))) {
            return undefined;
        }
        return { repo, base: (await git(mainDir(repo), ["merge-base", branch, head])).stdout.trim() };
    };

    // What a conversation working in `targets` is checked out in, and which repos it reads from the main checkout
    // instead: every other one with a commit to show, since one without has nothing a checkout could stand on either.
    const composedFor = async (
        id: string,
        recorded: readonly { repo: string }[],
        base: readonly { repo: string; base: string }[] | undefined,
        targets: readonly string[],
    ): Promise<{ readonly live: { repo: string; base: string | undefined }[]; readonly siblings: string[] }> => {
        const named = new Set(["root", ...recorded.map(({ repo }) => repo), ...targets]);
        const pins = new Map(base?.map((entry) => [entry.repo, entry.base]));
        const live: { repo: string; base: string | undefined }[] = [];
        const siblings: string[] = [];
        for (const repo of await liveRepos()) {
            const pinned = pins.get(repo);
            const head = named.has(repo) ? undefined : await composableHead(repo);
            if (named.has(repo) || (pinned !== undefined && pinned !== head) || (await holdsWork(worktreeDir(id, repo)))) {
                live.push({ repo, base: pinned });
            } else if (head !== undefined) {
                siblings.push(repo);
            }
        }
        return { live, siblings };
    };

    // A repo joining a conversation that already has its worktrees: unparking first means createOne finds the branch
    // and attaches instead of creating fresh.
    // A repo that was never here has no branch to unpark and gets a fresh one at main's head (or the pinned base a
    // snapshot supplied). Cut to the fence and scope as it is made, as a first checkout is: `.worktreeinclude`'s copies in a
    // folder with nothing tracked are ones narrowing afterwards leaves standing.
    const joinOne = async (id: string, repo: string, pinned: string | undefined, cut: Cut): Promise<{ repo: string; base: string } | undefined> =>
        placing(id, repo, async (leave) => ((await unparked(id, repo)) ? createOne(id, repo, leave, pinned, cut.fence, cut.scope) : undefined));

    // Brings a recorded composition to `want`: repos it lacks join, ones it doesn't name leave; root is never a leaver.
    // Leaving is releaseOne, so uncommitted edits land on agent/<id>; join and leave run concurrently.
    // `joinsOnly`: what an unnarrowed conversation does, keeping every repo it was born with and taking in each one that
    // can be composed since (`want` is then every live repo, so a repo missing from it has merely vanished, which
    // vanished-repos.ts settles, not this).
    const reconcile = async (
        id: string,
        recorded: readonly { repo: string; base: string }[],
        want: readonly { repo: string; base: string | undefined }[],
        cut: Cut,
        joinsOnly: boolean,
    ): Promise<readonly { repo: string; base: string }[]> => {
        const have = new Map(recorded.map((entry) => [entry.repo, entry]));
        const wanted = new Set(want.map(({ repo }) => repo));
        const leaving = joinsOnly ? [] : recorded.filter(({ repo }) => repo !== "root" && !wanted.has(repo));
        const joining = want.filter(({ repo }) => !have.has(repo));
        if (leaving.length === 0 && joining.length === 0) {
            return recorded;
        }
        const joined = new Map<string, { repo: string; base: string }>();
        await Promise.all([
            ...leaving.map(async ({ repo }) => {
                // Run, never blocking: a turn waits on this, and the owner moved the repo out by editing the selection.
                await runArchiveHooks(hookPlaces(id, [{ repo }])).catch((error) => logger.warn({ err: error, id, repo }, "agents: a leaving repo's archive hook failed"));
                await releaseOne(id, repo, undefined);
                logger.info({ id, repo }, "agents: repo left the conversation's composition");
            }),
            ...joining.map(async ({ repo, base }) => {
                const made = await joinOne(id, repo, base, cut);
                if (made !== undefined) {
                    joined.set(repo, made);
                    logger.info({ id, repo }, "agents: repo joined the conversation's composition");
                }
            }),
        ]);
        // Kept whole, every recorded repo in its recorded order, the joiners after it in `want`'s.
        return (joinsOnly ? [...recorded, ...joining] : want).flatMap(({ repo }) => have.get(repo) ?? joined.get(repo) ?? []);
    };

    // The end of a join: a repo read from the main checkout until now has its setup hook as a first checkout does, what is
    // still read from there is written down, and a turn already running sees the new checkouts in place of main's.
    const settleSiblings = async (id: string, joined: readonly { readonly repo: string }[], siblings: readonly string[], buildsHere: boolean | undefined): Promise<void> => {
        const before = new Set(await recordedSiblings(overlaysFor(id)));
        const first = joined.filter(({ repo }) => before.has(repo));
        await (buildsHere === false || first.length === 0 ? undefined : runSetupHooks(hookPlaces(id, first)));
        if (before.size !== siblings.length || siblings.some((repo) => !before.has(repo))) {
            await recordSiblings(overlaysFor(id), siblings);
        }
        await uncoverRepos(conversationDir(id), joined.map(({ repo }) => repo));
    };

    return {
        conversationDir,
        worktreeDir,
        mainDir,
        sessionStore: (entry) => claudeStoreOf(workspace.root, historyRoot, entry),
        presence: (id) => presenceOf(conversationDir(id), mainDir("root"), id, git, logger),
        attached: async (id, repo) => (await checkedOutBranch(worktreeDir(id, repo))) === `agent/${id}` && !(await isUnfinished(worktreeDir(id, repo))),
        onDisk: async () => new Set((await readdir(worktreesRoot).catch(undefinedIfMissing)) ?? []),
        elsewhere: elsewhereIn,
        snapshot: async () => {
            const heads = await Promise.all((await liveRepos()).map(async (repo) => ({ repo, base: await composableHead(repo) })));
            return heads.filter((entry): entry is { repo: string; base: string } => entry.base !== undefined);
        },
        ensure: async (id, recorded, base, namespaced, selection, fence, buildsHere, admissionOwner, checkoutPaths, targets) => {
            const branch = `agent/${id}`;
            const narrowed = selection !== undefined || fence !== undefined || checkoutPaths !== undefined;
            const lazy = targets !== undefined && !narrowed && (namespaced ?? true) && (await isolation.available()) ? await composedFor(id, recorded, base, targets) : undefined;
            // What the conversation should hold, root leading: every live repo, or the selected ones plus root, and
            // in either case only the ones the fence reaches.
            // Read live, not off the record, so a repo cloned since the last turn is seen whether or not the
            // conversation is selected.
            const available = lazy?.live ?? base ?? (await liveRepos()).map((repo) => ({ repo, base: undefined }));
            const live = selectedComposition(available, selection, fence, checkoutPaths);
            const releaseSpace = await reserveCompositionSpace(id, recorded, live, { ...options, historySpace: spaceForStart, mainDir, worktreeDir, head: composableHead, git, buildsHere, admissionOwner }, fence, checkoutPaths);
            try {
                if (recorded.length > 0) {
                    await eachRepo(recorded, "root-first", async (repo) => {
                        if (!(await standsWhole(id, repo))) {
                            await placing(id, repo, (leave) => repairOne(id, repo, leave));
                        }
                    });
                    // An unselected, unfenced conversation keeps every repo it was born with and takes in any composable
                    // since: a project folder whose repo was unborn when it began, a repo cloned after. Anything narrowed
                    // goes to what it should now hold, so a changed scope moves the checkout on the next turn.
                    const unnarrowed = selection === undefined && fence === undefined;
                    const repos = await reconcile(id, recorded, live, { fence, scope: checkoutPaths }, unnarrowed);
                    await sparsenComposition(id, repos, fence, checkoutPaths);
                    const joined = repos.filter(({ repo }) => !recorded.some((had) => had.repo === repo));
                    // Mid-turn only what joined: the rest is the running turn's own to arrange.
                    const arranged = viewIsLive(conversationDir(id)) ? joined : repos;
                    await settleSubmodulesOf(id, arranged);
                    await linkComposition(id, arranged, namespaced);
                    await settleSiblings(id, joined, lazy?.siblings ?? [], buildsHere);
                    // Asked only on the repair path: a checkout this call just created stands on `branch` by construction.
                    return { cwd: conversationDir(id), branch, repos, fence, elsewhere: await elsewhereIn(id, repos) };
                }
                // Root first: its checkout creates the dir nested worktrees mount into (root excludes each repo dir).
                const created = new Map<string, { repo: string; base: string }>();
                await eachRepo(live, "root-first", async (repo, { base: pinned }) => {
                    const made = await placing(id, repo, (leave) => createOne(id, repo, leave, pinned, fence, checkoutPaths));
                    if (made !== undefined) {
                        created.set(repo, made);
                    }
                });
                // Read back in discovery order, not completion order: root leads the composition, recorded for later
                // repairs.
                const repos = live.flatMap(({ repo }) => created.get(repo) ?? []);
                // Narrowed before the mirrors go in: `worktree add` checks the repository out whole, so the window where
                // a fenced conversation's folders exist on disk closes before its first turn can run.
                await sparsenComposition(id, repos, fence, checkoutPaths);
                await settleSubmodulesOf(id, repos);
                await linkComposition(id, repos, namespaced);
                // Once, on the new checkout, before its first turn: the repositories' approved setup hooks (checkout-hooks.ts).
                // Not for a runner's mirror, whose turn and builds run on the runner.
                await (buildsHere === false ? undefined : runSetupHooks(hookPlaces(id, repos)));
                await recordSiblings(overlaysFor(id), lazy?.siblings ?? []);
                return { cwd: conversationDir(id), branch, repos, fence, elsewhere: [] };
            } finally {
                releaseSpace();
            }
        },
        remove: async (id, recorded) => {
            await eachRepo(recorded, "root-last", (repo) =>
                takingAway(id, repo, async () => {
                    const main = mainDir(repo);
                    const target = worktreeDir(id, repo);
                    // An archived conversation's checkout went when it was archived, its record with it: nothing to ask
                    // git about, in a purge that asks it of thousands.
                    if ((await pathExists(target)) || (await adminFor(main, target)) !== undefined) {
                        await removeCheckout(main, target);
                    }
                    // Both spellings: archived commits sit on the parked shelf; `branch -D` alone leaves them
                    // unreachable.
                    await dropAgentRef(main, `agent/${id}`, git);
                    // refs it leaves behind cost nothing, and a submodule git cannot read must not keep the conversation.
                    await (repo === "root" ? undefined : dropSubmoduleRefs(main, id, git).catch((error: unknown) => logger.warn({ err: error, id, repo }, "agents: a deleted conversation's refs in a submodule stay")));
                }),
            );
            await rm(conversationDir(id), { recursive: true, force: true });
            await rm(overlaysFor(id), { recursive: true, force: true });
        },
        retire: async (id, recorded, title) => {
            // Two passes: every repo commits before any checkout goes, so a failure partway through leaves worktrees
            // standing, not a branch missing their work.
            // Pass 1 takes no repo lock: it only touches this agent's own worktree (index, HEAD, its own ref), so
            // archiving one agent never serializes behind the fleet.
            // An approved archive hook runs before anything is touched, and one that fails throws with every checkout
            // still standing (checkout-hooks.ts); revoking its approval is how the owner lets the retire go without it.
            await runArchiveHooks(hookPlaces(id, recorded));
            await Promise.all(recorded.map(({ repo }) => preserveOne(id, repo, title, false)));
            // Pass 2 needs the repo lock (admin area), but only per repo, so nested repos release concurrently with
            // each other.
            // Root goes last: removing its dir first would delete nested checkouts out from under their own `worktree
            // remove`, forcing a wasted prune fallback.
            await eachRepo(recorded, "root-last", (repo) => releaseOne(id, repo, title));
            await rm(conversationDir(id), { recursive: true, force: true });
            // The branch is the archive; overlays aren't part of it and get dropped like a plain removal's.
            await rm(overlaysFor(id), { recursive: true, force: true });
        },
        reapRepoCheckout: async (id, repo) => {
            // Root is the workspace itself, never the vanished repo, so asking for it risks trashing the whole
            // checkout.
            const target = worktreeDir(id, repo);
            await fills.settled(target);
            if (repo === "root" || !(await pathExists(target))) {
                return;
            }
            // Encoded like the git dirs beside it (history.ts reapGitDir): repo ids hold slashes; conversations stay
            // apart.
            const trashed = join(historyRoot, "trash", `${encodeURIComponent(repo)}-${id}-${Date.now()}`);
            try {
                await mkdir(dirname(trashed), { recursive: true });
                await rename(target, trashed);
                logger.warn({ id, repo, trashed }, "agents: reaped a deleted repo's checkout out of a conversation");
            } catch (error) {
                // The checkout stays where it is; warned rather than debugged since the next sweep retries it.
                logger.warn({ err: error, id, repo }, "agents: could not reap a deleted repo's checkout");
            }
        },
        prune: async (knownIds, archivedIds) => {
            // Asked of the registry after the listing, so a conversation minted after this sweep started is never unnamed.
            const standing = (await readdir(worktreesRoot).catch(undefinedIfMissing)) ?? [];
            const known = new Set(knownIds());
            const unnamed = standing.filter((name) => !known.has(name));
            if (unnamed.length > 0) {
                logger.info({ count: unnamed.length }, "agents: checkouts no conversation record names, left in place");
            }
            for (const repo of await liveRepos()) {
                // Under the repo lock since the sweep now runs concurrently with turns, touching what ensure/remove
                // touch too.
                await withRepoLock(repo, async () => {
                    const main = mainDir(repo);
                    await releaseGoneCheckouts(main);
                    if (await hasStaleWorktree(main)) {
                        // allow(silent-catch): Pruning stale metadata is optional; the subsequent add or sweep reports its own failure.
                        await git(main, ["worktree", "prune"]).catch(() => undefined);
                    }
                    // The ref half of the sweep: converges an archive that lost its repo lock to a crash.
                    const parked = await parkAgentRefs(main, new Set(archivedIds()), git).catch((error: unknown) => {
                        logger.warn({ err: error, repo }, "agents: branch park sweep failed");
                        return [];
                    });
                    if (parked.length > 0) {
                        logger.info({ repo, parked: parked.length }, "agents: swept agent branches off refs/heads");
                    }
                });
            }
            await (options.spares?.kept() === true ? spares.start() : undefined);
        },
        withRepoLock,
        repoBusy: (repo) => repoLock.depth(repo) > 0,
        healShared: async (repos) =>
            (await Promise.all(repos.map((repo) => withRepoLock(repo, () => healSharedCheckoutLinks({ mainDir, worktreeDir, conversationDir }, [repo], logger))))).flat(),
        relink: async (id, repos) => {
            const broken: string[] = [];
            await eachRepo(repos, "root-first", async (repo) => {
                // A checkout not on disk is retired, not broken: its branch is what sync and land read then. A main
                // repository git cannot read is its own fault, which sync and land already step around.
                if ((await isVacant(worktreeDir(id, repo))) || (await commonOf(mainDir(repo))) === undefined || (await linked(id, repo))) {
                    return;
                }
                if (!(await withRepoLock(repo, async () => (await unparked(id, repo)) && (await relinkOne(id, repo))))) {
                    broken.push(repo);
                }
            });
            return broken;
        },
        settleSubmodules: (id, repo) => settleSubmodulesOf(id, [{ repo }]),
        submodulesAt,
        giveBackSpares: spares.giveBack,
    };
};
