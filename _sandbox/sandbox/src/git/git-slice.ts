import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import type { GitBranch, GitChange, GitRemoteBranch, GitRemoteState, ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitCommit, GitPublishFileResult, StashEntry } from "@intentic/sandbox-contract/schemas/git/git-history";
import {
    defaultGit,
    gitCheckout,
    type GitCloneOptions,
    type GitRunner,
    gitClone,
    gitCommitAll,
    gitFullHead,
    gitHead,
    gitInit,
    gitListFiles,
    type GitStatus,
    gitStatus,
    gitSync,
    type GitSyncResult,
} from "@intentic/base/git";
import { defineSlice } from "../seams/slice.js";
import { changedFiles } from "./changes/changes.js";
import { headShaFromFiles } from "../store/git/head-files.js";
import {
    type ActionResult,
    checkoutRef,
    cherryPick,
    commitChanges,
    commitLog,
    createBranchAt,
    createTagAt,
    deleteTag,
    dropCommit,
    mergeCommit,
    pushTag,
    rebaseOnto,
    resetTo,
    revertCommit,
} from "./changes/changes-commits.js";
import { commitFileDiff, conflictedFileDiff, type DiffAsk, fileDiffs, refFileDiff, stagedFileDiff, unstagedFileDiff, workingFileDiff } from "./changes/changes-diff.js";
import { commitIndex, commitOnly, discardPaths, stageAll, stagePaths, unstagePaths } from "./changes/changes-index.js";
import { type IndexEntries, indexEntries, writeIndexEntries } from "./changes/chip-staging.js";
import { type ScratchScope, scratchOf } from "./changes/scratch.js";
import { stopTracking } from "./gitlinks/gitlinks.js";
import { followSubmoduleCommit } from "./gitlinks/submodule-follow.js";
import { createBranch, deleteBranch, listBranches, listRemoteBranches } from "./ops/branches.js";
import { type CommitScope, collectRepoDiff, type RepoDiff } from "./ops/commit-message.js";
import { abortOperation, type GitOperation, operationInProgress } from "./ops/operation.js";
import { publishFile } from "./ops/publish-file.js";
import { stashApply, stashChanges, stashDrop, stashList, stashPush } from "./ops/stash.js";
import { type UndoableAction, undoableAction, undoLastAction } from "./ops/undo.js";
import { fetchRemote, pullRemote, remoteState } from "./remote/remote.js";
import { remoteProjectOf } from "./remote/remote-urls.js";
import type { CommitSigner } from "../git-identity.js";
import type { CompositionCore, Services } from "../composition.js";
import { daemonPushRuns, type PushRuns } from "./ops/push-run.js";
import { type Backup, daemonBackup } from "./remote/backup/backup-status.js";
import { createSecretGate } from "./remote/backup/backup-secret-gate.js";

// Git as the daemon runs it on the workspace's repositories: status, history, changes, branches and remotes.
export interface GitSlice {
    // The main tree's pushes, shared by the Back up button and the back-up rule (conversations/land/settle/push-landed.ts).
    readonly pushRuns: PushRuns;
    // Whether the main tree's work is backed up, and the sends that make it so (git/remote/backup/backup-status.ts): every
    // automatic push goes through it, and so does the Push button while the sandbox runs hands-off.
    readonly backup: Backup;
    readonly git: {
        readonly init: (dir: string, separateGitDir?: string) => Promise<void>;
        readonly status: (dir: string) => Promise<GitStatus>;
        readonly listFiles: (dir: string) => Promise<string[]>;
        readonly commitAll: (dir: string, message: string, author: CommitSigner) => Promise<boolean>;
        readonly clone: (parentDir: string, name: string, cloneUrl: string, options?: GitCloneOptions) => Promise<void>;
        readonly checkout: (dir: string, ref: string) => Promise<void>;
        readonly head: (dir: string) => Promise<string>;
        // Unabbreviated HEAD sha, the form a sha-pinned capability config stores.
        readonly fullHead: (dir: string) => Promise<string>;
        readonly sync: (dir: string) => Promise<GitSyncResult>;
        // Changes review verbs: status split into index/worktree, index moves, whole-repo commits, discard, diffs.
        readonly changedFiles: (dir: string) => Promise<{
            branch?: string;
            head?: string;
            conflicted: GitChange[];
            staged: GitChange[];
            unstaged: GitChange[];
            // Object names status already reported per path; free here, a spawn per file elsewhere.
            blobs: Map<string, { head?: string; index?: string }>;
        }>;
        // `git`, where given, runs the moves instead of the slice's own: the stage run's killable runner (index-run.ts).
        readonly stagePaths: (dir: string, paths: readonly string[], git?: GitRunner) => Promise<void>;
        // The whole repository in one spawn, nothing built or chunked; why staging everything has no size limit.
        readonly stageAll: (dir: string, scratch?: readonly ScratchPath[], git?: GitRunner) => Promise<void>;
        // What a stage-everything leaves out of the checkout at `dir` because it looks like scratch.
        readonly scratchOf: (dir: string, scope: ScratchScope) => Promise<ScratchPath[]>;
        readonly unstagePaths: (dir: string, paths: readonly string[]) => Promise<void>;
        // Embedded repositories' gitlinks out of the index, their folders kept; refuses any other path (gitlinks.ts).
        readonly stopTracking: (dir: string, paths: readonly string[]) => Promise<void>;
        // A declared submodule's pointer moved to its new commit in a commit of the parent's own, where it was following
        // the submodule's checkout; the commit recorded, or undefined (gitlinks/submodule-follow.ts).
        readonly followSubmoduleCommit: (parentDir: string, path: string, signer: CommitSigner) => Promise<string | undefined>;
        // Index entries read and written exactly, so an origin chip can put back the staging it replaced (chip-staging.ts).
        readonly indexEntries: (dir: string, paths: readonly string[]) => Promise<IndexEntries>;
        readonly writeIndexEntries: (dir: string, entries: ReadonlyMap<string, string | undefined>) => Promise<void>;
        readonly commitIndex: (dir: string, message: string, author: CommitSigner, git?: GitRunner, hooks?: "run" | "skip") => Promise<boolean>;
        // Exactly `paths`, whatever else is staged or dirty; false when they match HEAD (seams/config-commits/settings-versions.ts).
        readonly commitOnly: (
            dir: string,
            paths: readonly string[],
            message: string,
            author: CommitSigner,
            git?: GitRunner,
        ) => Promise<boolean>;
        readonly discardPaths: (dir: string, paths?: readonly string[]) => Promise<void>;
        // Branches and the remote; remote verbs return an ActionResult since 'no remote' is an outcome, not an error.
        readonly listBranches: (dir: string) => Promise<GitBranch[]>;
        // Remote-tracking branches, so the switcher can pair main with origin/main instead of unrelated peers.
        readonly listRemoteBranches: (dir: string) => Promise<GitRemoteBranch[]>;
        readonly createBranch: (dir: string, name: string, start: string | undefined, checkout: boolean) => Promise<void>;
        readonly deleteBranch: (dir: string, name: string, force: boolean) => Promise<void>;
        // known.branch lets a caller that already holds the checked-out branch skip re-deriving it.
        readonly remoteState: (dir: string, known?: { readonly branch?: string | undefined }) => Promise<GitRemoteState>;
        readonly fetchRemote: (dir: string) => Promise<ActionResult>;
        readonly pullRemote: (dir: string, author: CommitSigner) => Promise<ActionResult>;
        // Where the repo is online (host + owner/name), so it can be matched against a project id from elsewhere.
        readonly remoteProjectOf: (dir: string) => Promise<{ host: string; project: string } | undefined>;
        // One file onto the default branch and out to the remote in one step; write is passed in by the router.
        readonly publishFile: (
            dir: string,
            file: { path: string; content: string; message: string },
            write: (content: string) => Promise<void>,
        ) => Promise<GitPublishFileResult>;
        // The working tree's two diffs, one per Changes-panel side; fileDiff's ref is a conversation's base sha.
        readonly stagedFileDiff: (dir: string, path: string) => Promise<FileDiff>;
        readonly unstagedFileDiff: (dir: string, path: string) => Promise<FileDiff>;
        readonly conflictedFileDiff: (dir: string, path: string) => Promise<FileDiff>;
        readonly fileDiff: (dir: string, path: string, ref: string) => Promise<FileDiff>;
        readonly refFileDiff: (dir: string, path: string, base: string, tip: string) => Promise<FileDiff>;
        // Several files' diffs in one read, each ask naming its own comparison; undefined is a file its route refused.
        readonly fileDiffs: (dir: string, asks: readonly (DiffAsk | undefined)[]) => Promise<FileDiffs>;
        // Git-history graph, read-only: one repo's commit log across all refs, lazy per-commit detail on request.
        readonly commitLog: (dir: string, limit: number, skip?: number) => Promise<{ branch?: string; commits: GitCommit[]; hasMore: boolean }>;
        // What one repo contributes to an AI commit message: recent subjects, file list, and the diff to be recorded.
        readonly collectRepoDiff: (repo: string, dir: string, scope: CommitScope) => Promise<RepoDiff>;
        readonly commitChanges: (dir: string, sha: string) => Promise<GitChange[]>;
        readonly commitFileDiff: (dir: string, sha: string, path: string) => Promise<FileDiff>;
        // The halted-operation pair, for what a terminal left (a rebase stopped on conflict), not this daemon's verbs.
        readonly operationInProgress: (dir: string) => Promise<GitOperation | undefined>;
        readonly abortOperation: (dir: string, operation: GitOperation) => Promise<void>;
        // The stash, read here because nothing else used to; an entry is a commit, which is why it reads like one.
        readonly stashList: (dir: string) => Promise<StashEntry[]>;
        readonly stashChanges: (dir: string, ref: string) => Promise<GitChange[]>;
        readonly stashPush: (
            dir: string,
            options: { message?: string; includeUntracked?: boolean },
        ) => Promise<{ ok: true } | { ok: false; reason: string }>;
        readonly stashApply: (dir: string, ref: string, pop: boolean) => Promise<{ ok: true } | { ok: false; reason: string }>;
        readonly stashDrop: (dir: string, ref: string) => Promise<void>;
        // Walks the current branch back off its own reflog, the ref-level complement to a checkpoint restore.
        readonly undoableAction: (dir: string) => Promise<UndoableAction | undefined>;
        readonly undoLastAction: (
            dir: string,
            expectedPreviousSha: string,
            discardChanges: boolean,
        ) => Promise<{ ok: true; action: UndoableAction } | { ok: false; reason: string }>;
        // Graph write actions: non-destructive refs return void and propagate errors, sequence ops return a value.
        readonly createBranchAt: (dir: string, name: string, sha: string) => Promise<void>;
        readonly createTagAt: (dir: string, name: string, sha: string) => Promise<void>;
        // The other two things one does with a tag, so a tag pill is not create-only.
        readonly deleteTag: (dir: string, name: string, remote: string | undefined) => Promise<void>;
        readonly pushTag: (dir: string, name: string, remote: string) => Promise<ActionResult>;
        readonly checkoutRef: (dir: string, ref: string) => Promise<void>;
        readonly resetTo: (dir: string, sha: string, mode: "soft" | "mixed" | "hard") => Promise<void>;
        readonly revertCommit: (dir: string, sha: string, author: CommitSigner) => Promise<ActionResult>;
        readonly cherryPick: (dir: string, sha: string, author: CommitSigner) => Promise<ActionResult>;
        readonly mergeCommit: (dir: string, sha: string, author: CommitSigner) => Promise<ActionResult>;
        readonly rebaseOnto: (dir: string, sha: string, author: CommitSigner) => Promise<ActionResult>;
        readonly dropCommit: (dir: string, sha: string, author: CommitSigner) => Promise<ActionResult>;
    };
}

// `defaultGit` with the credential gateway's rewrites under every call (capabilities/broker/daemon-git-env.ts), for the
// verbs that reach a remote; a call's own env still wins.
const daemonGit = async (services: Pick<Services, "daemonGitEnv">, extra: Readonly<Record<string, string>> = {}): Promise<GitRunner> => {
    const env = { ...(await services.daemonGitEnv()), ...extra };
    return (dir, args, own) => defaultGit(dir, args, { ...env, ...own });
};

// The slice as the daemon runs it: every verb is the real subprocess function, so a new one is a line here and its
// declaration above, never a line in composition.ts.
const createGitSlice = ({ whole }: CompositionCore): GitSlice => {
    const pushRuns = daemonPushRuns(whole);
    const backup = daemonBackup(whole, pushRuns);
    // The secret check (remote/backup/backup-secret-gate.ts): no automatic push, and no push while hands-off, sends what
    // looks like a password, token or key. The logger is read per warning, from services finished after this is built.
    backup.registerGate(createSecretGate({ warn: (...args: Parameters<Services["logger"]["warn"]>) => whole().logger.warn(...args) }));
    return {
        pushRuns,
        backup,
        git: gitVerbs(whole),
    };
};

// a file this cannot read is git's to read, which answers or fails as it always did.
const headFromFiles = (dir: string): Promise<string | undefined> => headShaFromFiles(dir).catch(() => undefined);

// How git abbreviates a commit of the checkout at `dir`, asked once per commit: the few extensions and plugins installed,
// each at one commit until it is updated. The oldest goes first.
const SHORT_HEADS = 64;
const shortHeads = new Map<string, Promise<string>>();
const shortHead = async (dir: string): Promise<string> => {
    const sha = await headFromFiles(dir);
    if (sha === undefined) {
        return gitHead(dir);
    }
    const key = `${dir}\0${sha}`;
    const held = shortHeads.get(key);
    if (held !== undefined) {
        return held;
    }
    const reading = defaultGit(dir, ["rev-parse", "--short", sha]).then(({ stdout }) => stdout.trim());
    shortHeads.set(key, reading);
    const [oldest] = shortHeads.keys();
    if (shortHeads.size > SHORT_HEADS && oldest !== undefined) {
        shortHeads.delete(oldest);
    }
    // A read that failed is not kept: the next ask reads again.
    reading.catch(() => shortHeads.delete(key));
    return reading;
};

const gitVerbs = (whole: CompositionCore["whole"]): GitSlice["git"] => ({
    init: gitInit,
    status: gitStatus,
    listFiles: gitListFiles,
    commitAll: gitCommitAll,
    clone: gitClone,
    checkout: gitCheckout,
    // Off HEAD's own files. Every caller reads an installed extension's or plugin's own checkout, which the extensions
    // list, each bundle and each capability status ask after on every read.
    head: shortHead,
    fullHead: async (dir) => (await headFromFiles(dir)) ?? gitFullHead(dir),
    // Never prompting (nobody is at a turn-start sync to answer), and through the gateway for a remote only it reaches.
    sync: async (dir) => gitSync(dir, await daemonGit(whole(), { GIT_TERMINAL_PROMPT: "0" })),
    changedFiles,
    stagePaths,
    stageAll,
    scratchOf,
    unstagePaths,
    stopTracking,
    followSubmoduleCommit,
    indexEntries,
    writeIndexEntries,
    commitIndex,
    commitOnly,
    discardPaths,
    listBranches,
    listRemoteBranches,
    createBranch,
    deleteBranch,
    remoteState,
    fetchRemote: async (dir) => fetchRemote(dir, await daemonGit(whole())),
    pullRemote: async (dir, author) => pullRemote(dir, author, await daemonGit(whole())),
    remoteProjectOf: (dir) => remoteProjectOf(dir, defaultGit),
    publishFile,
    stagedFileDiff,
    unstagedFileDiff,
    conflictedFileDiff,
    fileDiff: workingFileDiff,
    refFileDiff,
    fileDiffs,
    commitLog,
    operationInProgress,
    abortOperation,
    undoableAction,
    undoLastAction,
    stashList,
    stashChanges,
    stashPush,
    stashApply,
    stashDrop,
    collectRepoDiff,
    commitChanges,
    commitFileDiff,
    createBranchAt,
    createTagAt,
    deleteTag,
    pushTag,
    checkoutRef,
    resetTo,
    revertCommit,
    cherryPick,
    mergeCommit,
    rebaseOnto,
    dropCommit,
});

export const gitSlice = defineSlice<GitSlice>({ build: createGitSlice, stop: (members) => members.backup.stop() });
