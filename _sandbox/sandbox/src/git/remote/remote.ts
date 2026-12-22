import type { GitRemoteState } from "@intentic/sandbox-contract/schemas/git/git";
import { exitCodeOf, stderrOf } from "@intentic/base/errors";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { keptRemote } from "../feed/upstream-memo.js";
import { upstreamOf } from "../ops/branches.js";
import type { ActionResult } from "../changes/changes-commits.js";
import { gitFailureReason, identity } from "../git.js";
import { headBranchFromFiles } from "../../store/git/head-files.js";
import { integrateUpstream } from "./follow-upstream.js";

type Author = { readonly name: string; readonly email: string };

// Remote state and the fetch/pull/push verbs; failures return as `ActionResult` or an empty `GitRemoteState`, never an
// exception. Git here never prompts: piped stdio already runs non-interactively, so a credential-less fetch fails fast.

const run = async (dir: string, args: readonly string[], git: GitRunner): Promise<ActionResult> => {
    try {
        await git(dir, args);
        return { ok: true };
    } catch (error) {
        return { ok: false, reason: gitFailureReason(error, "git failed") };
    }
};

// The daemon's own runners, whose answers may come off git's files or from memory; a caller's own runner is always asked.
const isDaemons = (git: GitRunner): boolean => git === defaultGit || git === politeGit;

// origin by name when present, else the first remote git lists (alphabetical order, not preference).
const configuredRemote = async (dir: string, git: GitRunner): Promise<string | undefined> => {
    const names = (await git(dir, ["remote"])).stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    return names.includes("origin") ? "origin" : names[0];
};

// The checked-out branch, or undefined when detached. An unborn branch is named (`branch --show-current` prints it).
// The daemon's own runners read it off HEAD (head-files.ts): following the remote and the backup status asked it of every
// repository on every pass, 16,500 processes a day (2026-12-22). A runner of the caller's own is answered by git.
const currentBranch = async (dir: string, git: GitRunner): Promise<string | undefined> => {
    // allow(silent-catch): a HEAD this cannot read is git's to read.
    const read = isDaemons(git) ? await headBranchFromFiles(dir).catch(() => undefined) : undefined;
    // allow(silent-catch): a repo git cannot read has no branch to name either, and every caller answers that case already.
    return read === undefined ? (await git(dir, ["branch", "--show-current"]).catch(() => undefined))?.stdout.trim() || undefined : read.branch;
};

// Every field is optional-or-zero and never thrown; no remote, no upstream, and detached HEAD are normal. `remote`
// falls back to `origin` only when the branch has no upstream of its own, and only then does this spawn `git remote`.
// The changes scan asks this of every repo on every poll, so neither read costs a process while nothing moved: where the
// branch stands and the remote's name are both kept while the files they are read from say the same (upstream-memo.ts).
export const remoteState = async (
    dir: string,
    known: { readonly branch?: string | undefined } = {},
    git: GitRunner = defaultGit,
): Promise<GitRemoteState> => {
    const branch = known.branch ?? (await currentBranch(dir, git));
    const remotes = (): Promise<string | undefined> => {
        const read = (): Promise<string | undefined> => configuredRemote(dir, git);
        // allow(silent-catch): a repository git cannot read reads as one with no remote.
        return (isDaemons(git) ? keptRemote(dir, git, read) : read()).catch(() => undefined);
    };
    // No branch to send (detached HEAD, or one with no commit yet): report the configured remote so a sync bar still shows.
    const branchless = async (): Promise<GitRemoteState> => {
        const state: GitRemoteState = { ahead: 0, behind: 0 };
        const configured = await remotes();
        if (configured !== undefined) {
            state.remote = configured;
        }
        return state;
    };
    if (branch === undefined || branch === "") {
        return branchless();
    }
    // allow(silent-catch): a repository git cannot read reads as one with no upstream.
    const tracking = await upstreamOf(dir, branch, git).catch(() => undefined);
    // Unborn (a clone of an empty repository) reads as branchless: read as "remote, no upstream" it would offer a
    // Publish whose push git refuses (`src refspec … does not match any`).
    if (tracking?.unborn === true) {
        return branchless();
    }
    if (tracking?.upstream !== undefined && tracking.upstream !== "" && tracking.remote !== undefined) {
        return { remote: tracking.remote, branch, upstream: tracking.upstream, ahead: tracking.ahead, behind: tracking.behind };
    }
    // No upstream: this is the only case that needs `git remote`.
    const configured = await remotes();
    return {
        ...(configured !== undefined ? { remote: configured } : {}),
        branch,
        ahead: tracking?.ahead ?? 0,
        behind: tracking?.behind ?? 0,
    };
};

// Updates remote-tracking refs without touching the worktree, making ahead/behind meaningful. `--prune` drops refs for
// branches deleted upstream so a stale behind count can't linger.
export const fetchRemote = async (dir: string, git: GitRunner = defaultGit): Promise<ActionResult> => run(dir, ["fetch", "--prune", "--quiet"], git);

// `reset --keep` names each refused path in quotes on an `error:` line; the trailing `fatal:` names only a sha.
// allow(dependency-text): git reset --keep (run untranslated); no path read falls back to git's own verdict line.
const refusedPaths = (error: unknown): string[] =>
    (stderrOf(error) ?? "")
        .split("\n")
        .filter((line) => line.startsWith("error:"))
        .flatMap((line) => /'([^']+)'/.exec(line)?.[1] ?? []);

const localCommits = (ahead: number): string => (ahead === 1 ? "1 local commit" : `${ahead} local commits`);

// Whether a merge sits among the commits only this branch has. Following the remote makes one whenever both sides moved
// (follow-upstream.ts), and `git replay` refuses a range that holds one, so a remote that moved again before the push
// left Sync with nothing but that refusal (2026-12-15, 2026-12-22).
const holdsMerge = async (dir: string, branch: string, upstream: string, git: GitRunner): Promise<boolean> =>
    (await git(dir, ["rev-list", "--merges", "--max-count=1", `${upstream}..refs/heads/${branch}`])).stdout.trim() !== "";

// Local-only commits rebuilt on `upstream` by `git replay`, which writes no file, index or ref; `reset --keep` then moves
// the checkout as a fast-forward would, refusing rather than touching an uncommitted file the move would change.
// `replay.refAction=print` keeps it that way: git 2.53 made replay move the refs itself by default, which would move the
// checked-out branch under an index and worktree left at the old tip. Older git ignores the key, and only prints.
const replayOnto = async (dir: string, branch: string, upstream: string, ahead: number, author: Author, git: GitRunner): Promise<ActionResult> => {
    let replayed: string;
    try {
        const replay = ["-c", "replay.refAction=print", "replay", "--onto", upstream, `${upstream}..refs/heads/${branch}`];
        replayed = (await git(dir, [...identity(author), ...replay])).stdout;
    } catch (error) {
        // Exit 1 with nothing printed is a conflict; any other exit prints its own reason.
        return exitCodeOf(error) === 1
            ? { ok: false, reason: `${localCommits(ahead)} conflict with ${upstream}; rebase in a terminal to resolve them` }
            : { ok: false, reason: gitFailureReason(error, "git replay failed") };
    }
    const prefix = `update refs/heads/${branch} `;
    const tip = replayed
        .split("\n")
        .find((line) => line.startsWith(prefix))
        ?.slice(prefix.length)
        .split(" ")[0];
    if (tip === undefined || tip === "") {
        return { ok: false, reason: `git replay named no new tip for ${branch}` };
    }
    try {
        await git(dir, ["reset", "--quiet", "--keep", tip], { GIT_REFLOG_ACTION: `pull: replay onto ${upstream}` });
        return { ok: true };
    } catch (error) {
        const paths = refusedPaths(error);
        return paths.length === 0
            ? { ok: false, reason: gitFailureReason(error, "git reset failed") }
            : { ok: false, reason: `uncommitted changes to ${paths.join(", ")} overlap ${upstream}; commit or discard them, then sync` };
    }
};

// The branch brought up to `upstream` as following the remote does it (follow-upstream.ts), every local commit kept as it is.
const integrated = async (
    dir: string,
    upstream: string,
    counts: { readonly ahead: number; readonly behind: number },
    author: Author,
    git: GitRunner,
): Promise<ActionResult> => {
    const outcome = await integrateUpstream(dir, upstream, counts, { author, reflogAction: `pull: ${upstream}` }, git);
    switch (outcome.status) {
        case "conflicted":
            return { ok: false, reason: `${localCommits(counts.ahead)} conflict with ${upstream}; merge in a terminal to resolve them` };
        case "refused":
            return { ok: false, reason: outcome.reason };
        default:
            return { ok: true };
    }
};

// Where a branch publishes, said once for push and pull: its upstream's own remote and ref, or, for a branch never
// pushed, the repo's configured remote under the branch's own name. So a pull before a first publish (one rejected
// because the remote already has the branch) levels with the very ref that publish will write, without assigning an
// upstream until it succeeds. Throws when the upstream cannot be read: a failed read must never send a tracked branch
// to another remote. Undefined when the repo has no remote at all.
interface Destination {
    readonly remote: string;
    readonly upstream: string;
    // Whether the branch already tracks it; a push that publishes it sets the upstream (`-u`).
    readonly tracked: boolean;
}

const destinationOf = async (dir: string, branch: string, git: GitRunner): Promise<Destination | "unborn" | undefined> => {
    const tracking = await upstreamOf(dir, branch, git);
    if (tracking.unborn === true) {
        return "unborn";
    }
    const remote = tracking.remote ?? (await configuredRemote(dir, git).catch(() => undefined));
    return remote === undefined ? undefined : { remote, upstream: tracking.upstream ?? `${remote}/${branch}`, tracked: tracking.upstream !== undefined };
};

const pullTarget = async (dir: string, git: GitRunner): Promise<(Destination & { readonly branch: string }) | undefined> => {
    const branch = (await git(dir, ["branch", "--show-current"])).stdout.trim();
    if (branch === "") {
        return undefined;
    }
    const destination = await destinationOf(dir, branch, git);
    // Unborn: git's own pull fast-forwards onto whatever the remote has since gained.
    return destination === undefined || destination === "unborn" ? undefined : { branch, ...destination };
};

// Levels a branch with its upstream: behind-only fast-forwards, diverged replays the local-only commits onto upstream. Only
// where those already hold a merge does it merge again: replaying them flat would lose how that merge resolved its
// conflicts. Every refusal leaves branch, index and worktree exactly as they were.
export const pullRemote = async (dir: string, author: Author, git: GitRunner = defaultGit): Promise<ActionResult> => {
    let tracked: Awaited<ReturnType<typeof pullTarget>>;
    try {
        tracked = await pullTarget(dir, git);
    } catch (error) {
        return { ok: false, reason: gitFailureReason(error, "could not read the branch's upstream") };
    }
    // Detached or without a remote: git's own pull names what is missing.
    if (tracked === undefined) {
        return run(dir, ["pull", "--ff-only", "--quiet"], git);
    }
    const fetched = await run(dir, ["fetch", "--quiet", tracked.remote], git);
    if (!fetched.ok) {
        return fetched;
    }
    // Count against the fetched destination even before this branch has an upstream. Refuse unrelated histories:
    // replaying their entire history would silently combine two different projects.
    let ahead: number;
    let behind: number;
    try {
        await git(dir, ["merge-base", `refs/heads/${tracked.branch}`, tracked.upstream]);
        const { stdout } = await git(dir, ["rev-list", "--left-right", "--count", `refs/heads/${tracked.branch}...${tracked.upstream}`]);
        const [left, right] = stdout.trim().split(/\s+/);
        ahead = Number(left);
        behind = Number(right);
    } catch (error) {
        return { ok: false, reason: gitFailureReason(error, `could not compare this branch with ${tracked.upstream}; check that they share history`) };
    }
    if (behind === 0) {
        return { ok: true };
    }
    try {
        return ahead > 0 && !(await holdsMerge(dir, tracked.branch, tracked.upstream, git))
            ? await replayOnto(dir, tracked.branch, tracked.upstream, ahead, author, git)
            : await integrated(dir, tracked.upstream, { ahead, behind }, author, git);
    } catch (error) {
        return { ok: false, reason: gitFailureReason(error, "git merge failed") };
    }
};

// The checked-out branch and what it tracks; undefined when detached, unborn or tracking nothing.
export const trackedBranch = async (dir: string, git: GitRunner = defaultGit): Promise<{ branch: string; upstream: string; remote: string } | undefined> => {
    const branch = await currentBranch(dir, git);
    if (branch === undefined) {
        return undefined;
    }
    const { upstream, remote } = await upstreamOf(dir, branch, git).catch(() => ({ upstream: undefined, remote: undefined }));
    return upstream === undefined || remote === undefined ? undefined : { branch, upstream, remote };
};

// Push plan: the branch's own remote (not the first configured one) and `-u` only when it has no upstream yet. Shared
// with the terminal push so remote/branch/publish is decided once. `onto` sends the branch to another branch of that
// remote instead (the backup's review branch, backup/backup-review.ts), never moving what it tracks and never forced:
// `git push origin main:refs/heads/intentic/main`.
export type PushPlan = { readonly ok: true; readonly args: readonly string[] } | { readonly ok: false; readonly reason: string };

export interface PushPlanOptions {
    readonly branch?: string;
    readonly onto?: string;
}

export const pushPlan = async (dir: string, options: PushPlanOptions, git: GitRunner = defaultGit): Promise<PushPlan> => {
    const branch = options.branch ?? (await currentBranch(dir, git));
    if (branch === undefined || branch === "") {
        return { ok: false, reason: "no branch checked out" };
    }
    // A failed upstream read is refused, never planned as a first push: that would send the branch with `-u` to another
    // remote and repoint its upstream there.
    let destination: Destination | "unborn" | undefined;
    try {
        destination = await destinationOf(dir, branch, git);
    } catch (error) {
        return { ok: false, reason: gitFailureReason(error, "could not read the branch's upstream") };
    }
    if (destination === "unborn") {
        return { ok: false, reason: `${branch} has no commits yet, so there is nothing to push; commit something first` };
    }
    if (destination === undefined) {
        return { ok: false, reason: "no remote configured" };
    }
    if (options.onto !== undefined) {
        return { ok: true, args: ["push", destination.remote, `${branch}:refs/heads/${options.onto}`] };
    }
    return { ok: true, args: ["push", ...(destination.tracked ? [] : ["-u"]), destination.remote, branch] };
};

export const pushBranch = async (dir: string, options: { readonly branch?: string }, git: GitRunner = defaultGit): Promise<ActionResult> => {
    const plan = await pushPlan(dir, options, git);
    if (!plan.ok) {
        return plan;
    }
    // `--quiet` here, not in the plan: an inline push has no watcher; the terminal one prints progress.
    return run(dir, [...plan.args, "--quiet"], git);
};
