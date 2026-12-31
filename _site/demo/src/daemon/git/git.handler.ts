import { inGitView } from "./gitView";
import { refuse } from "@intentic/contract-serve";
import { fileBody, fileDiff, REMOTE_REPOS, REPOS } from "../../fixture/workspace";
import { reposAt } from "../../fixture/home/assistant";
import { graphOf } from "./gitGraph";
import { commit, dirtyPaths, discard, gitChanges, indexRunState, stage, startIndexRun, stopTracking, unstage } from "./gitIndex";
import { pendingDiff } from "./gitPending";
import { cancelPush, everyPush, fetch, publishFile, pull, pushState, pushTag, startPush } from "./gitPush";
import { branchList, commitDiff, commitFileDiff, gitLog, stashDiff, stashList, undoableOf } from "./gitReads";
import { abort, checkout, createBranch, createBranchAt, createTag, deleteBranch, deleteTag, operation, returnToMainLine, stashApply, stashDrop } from "./gitRefs";
import { cherryPick, drop, merge, rebase, reset, revert, undo } from "./gitRewrite";
import { type Doors, okAfter } from "../doors";
import { branchLandings } from "./branchLandings";
import { backupNow, backupStatus } from "./backup";
import { mergedWork } from "./mergedWork";
import { inTime, PACE } from "./pace";
import { dropQueuedCommit, queueCommit, queuedCommits, queueLandingCommit } from "./queuedCommits";

// Every repo's git, simulated for the page load over one commit graph per repo (daemon/gitGraph.ts): the index moves and
// commits of the Changes panel, the log, branches, tags, stash and undo of the history view, and fetch, pull and push
// against a simulated remote. A write changes what the next read says, and moves the refs every open window re-reads.

// A file as it stands on disk; a path the workspace does not carry is the daemon's NOT_FOUND.
const onDisk = (repo: string, path: string) => {
    graphOf(repo);
    const content = fileBody(repo === `root` ? path : `${repo}/${path}`);
    return content === undefined ? refuse(`not found`, 404) : { path, content };
};

export const gitDoors = {
    branchLandings: ({ repo, branch, before }) => branchLandings(repo, branch, before),
    repos: (_input, { url }) => ({ repos: reposAt(url, REPOS) }),
    changes: ({ view } = {}) => inTime(PACE.read, () => inGitView(view, gitChanges)),
    viewChanges: ({ view }) => inTime(PACE.read, () => inGitView(view, gitChanges)),
    fileDiff: ({ view, repo, path }) => inGitView(view, () => pendingDiff(repo, path) ?? fileDiff(repo, path)),
    fileDiffs: ({ view, repo, files }) =>
        inGitView(view, () => ({ diffs: files.map(({ path }) => ({ diff: pendingDiff(repo, path) ?? fileDiff(repo, path) })) })),
    branches: ({ view, repo }) => inGitView(view, () => branchList(repo)),
    stage: ({ view, repo, ...target }) => inTime(PACE.move, () => inGitView(view, () => stage(repo, target))),
    unstage: ({ view, repo, ...target }) => inTime(PACE.move, () => inGitView(view, () => unstage(repo, target))),
    stopTracking: ({ view, repo, paths }) => inGitView(view, () => stopTracking(repo, paths)),
    commit: ({ view, repo, message, stage: stageFirst }) => inGitView(view, () => commit(repo, message, stageFirst)),
    indexRunStart: (start) => inGitView(start.view, () => startIndexRun(start)),
    indexRunState: ({ view, repo }) => inGitView(view, () => indexRunState(repo)),
    indexRunCancel: () => ({ ok: true }),
    discard: ({ view, repo, ...target }) => inGitView(view, () => discard(repo, target)),
    log: ({ view, repo, limit, skip }) => inGitView(view, () => gitLog(repo, limit, skip)),
    merged: ({ limit } = {}) => mergedWork(limit),
    commitDiff: ({ repo, sha }) => commitDiff(repo, sha),
    commitFileDiff: ({ repo, sha, path }) => commitFileDiff(repo, sha, path),
    readFile: ({ repo, path }) => onDisk(repo, path),
    operation: ({ repo }) => operation(repo),
    abort: ({ view, repo }) => inGitView(view, () => abort(repo)),
    undoable: ({ repo }) => {
        const action = undoableOf(graphOf(repo));
        return action === undefined ? { repo } : { repo, action };
    },
    undo: ({ repo, previousSha, discardChanges }) => undo(repo, previousSha, discardChanges === true),
    stashes: ({ repo }) => stashList(repo),
    stashDiff: ({ repo, ref }) => stashDiff(repo, ref),
    stashApply: ({ repo, ref, pop }) => stashApply(repo, ref, pop === true, dirtyPaths(repo)),
    stashDrop: ({ repo, ref }) => stashDrop(repo, ref),
    checkout: ({ repo, ref }) => checkout(repo, ref),
    returnToMainLine: ({ repo }) => returnToMainLine(repo),
    createBranch: ({ repo, sha, name }) => createBranch(repo, sha, name),
    createBranchAt: ({ repo, name, start, checkout: andCheckout }) => createBranchAt(repo, name, start, andCheckout === true),
    deleteBranch: ({ repo, name, force }) => deleteBranch(repo, name, force === true),
    createTag: ({ repo, sha, name }) => createTag(repo, sha, name),
    deleteTag: ({ repo, name, remote }) => deleteTag(repo, name, remote),
    pushTag: ({ repo, name, remote }) => pushTag(repo, name, remote),
    merge: ({ repo, sha }) => merge(repo, sha),
    rebase: ({ repo, sha }) => rebase(repo, sha),
    cherryPick: ({ repo, sha }) => cherryPick(repo, sha),
    revert: ({ repo, sha }) => revert(repo, sha),
    drop: ({ repo, sha }) => drop(repo, sha),
    reset: ({ repo, sha, mode }) => reset(repo, sha, mode),
    fetch: ({ view, repo }) => inGitView(view, () => fetch(repo)),
    pull: ({ view, repo }) => inGitView(view, () => pull(repo)),
    push: ({ view, repo, branch }) => inGitView(view, () => startPush(repo, branch)),
    pushState: ({ view, repo }) => inGitView(view, () => pushState(repo)),
    pushCancel: ({ view, repo }) => inGitView(view, () => cancelPush(repo)),
    // Every copy's last push of each repository, as the daemon answers a page that reloaded mid-push (gitPush.ts).
    pushes: () => everyPush(),
    // A Commit pressed while its message is still being written, kept here rather than in the page (queuedCommits.ts).
    queueCommit: ({ view, origin, repos }) => inTime(PACE.queue, () => queueCommit(view, origin, repos)),
    queueLandingCommit: ({ view, origin, message }) => inTime(PACE.queue, () => queueLandingCommit(view, origin, message)),
    queuedCommits: () => queuedCommits(),
    dropQueuedCommit: ({ id }) => okAfter(() => dropQueuedCommit(id)),
    // Where each repo lives online, matched against the registry for the publish path picker.
    remoteRepos: () => ({ repos: [...REMOTE_REPOS] }),
    publishFile: ({ repo, path, content, message }) => publishFile(repo, path, content, message),
    // Whether the work is backed up, acted out per tab by `?backup=` (backup.ts).
    backup: () => backupStatus(),
    backupNow: () => backupNow(),
    backupAllow: () => {
        backupNow();
        return { ok: true } as const;
    },
} satisfies Doors<`git`>;
