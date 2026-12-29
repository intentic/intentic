import { ChangeRevisionSchema } from "./change-revision.js";
import { GitRepoParamSchema } from "./git-view.js";
import { z } from "zod";
import { GitChangeSchema } from "./git-change.js";
import { HooksSkippedSchema, PushRefusalSchema, PushSentBySchema, PushStopSchema } from "./push-refusal.js";
import { AgentProviderSchema } from "../agent.js";
import { LandConflictSchema, LandedMessageSchema, LandingExtensionsSchema } from "../agents.js";
import { CommandRunSchema } from "../ci.js";
import { RefNameSchema } from "../internal.js";
import { MainBranchSchema } from "../shared.js";

// Which working-tree diff a row names: a path can be both staged and edited again, so side is required.
// staged: index vs HEAD.
// unstaged: worktree vs index (untracked ⇒ no before side).
// conflicted: HEAD vs worktree, markers included (no stage 0 to diff against).
export const GitDiffSideSchema = z.enum(["staged", "unstaged", "conflicted"]);
export type GitDiffSide = z.infer<typeof GitDiffSideSchema>;

// The origin that names the files no conversation landed: the owner's own edits, a terminal's, anything unattributed.
// Not a conversation id, so no session uuid can collide with it.
export const UNATTRIBUTED_ORIGIN = "yours";

// What a bulk git action applies to, never simply a list of paths (unbounded, unlike a review's rows).
// paths: exactly these, from a list a browser already drew.
// scope: a description the daemon resolves against live status, so nothing here can be stale.
// neither: the whole repository.
export const GitScopeSchema = z.object({
    side: GitDiffSideSchema.optional().describe(
        "Narrow to one of the three lists a repository's changes split into. Leave it out for all of them, which is the whole repository.",
    ),
    // Same attribution as `RepoChanges.origins`; a path list would miss files beyond what's on screen.
    origin: z
        .string()
        .min(1)
        .optional()
        .describe(
            `Narrow to the files one conversation landed, or "${UNATTRIBUTED_ORIGIN}" for the files none landed. Leave it out for everyone's, including your own edits.`,
        ),
});
export type GitScope = z.infer<typeof GitScopeSchema>;

// Wire bound on an explicit path list, not a git/argv limit; past a few hundred rows, name a scope instead.
export const MAX_ACTION_PATHS = 1000;

const ActionPathsSchema = z
    .array(z.string().min(1))
    .max(MAX_ACTION_PATHS)
    .describe("Exactly these repository-relative paths. For anything bigger than a hand-picked selection, describe a scope instead.");

// Two optional fields rather than a union: `{}` (the whole repository) is a meaningful value a discriminated union
// cannot spell.
export const GitTargetSchema = z.object({
    paths: ActionPathsSchema.optional(),
    scope: GitScopeSchema.optional().describe(
        "What to act on, described rather than listed, so it covers every matching file in the repository and not just the ones a list could hold.",
    ),
});
export type GitTarget = z.infer<typeof GitTargetSchema>;

// Both together is refused: silently preferring one would make the other a lie.
const ONE_TARGET = { message: "name paths or a scope, not both" } as const;
const oneTarget = (target: GitTarget): boolean => target.paths === undefined || target.scope === undefined;

// What a commit records; the index already does path selection, so `stage` only says what to add first.
// absent: commit whatever is already staged.
// {}: stage everything, then commit.
// { scope }: stage what the scope names, then commit.
// { paths }: stage exactly those paths, then commit.
// Never `commit --only`: a partial commit over a half-staged file would record the worktree while the row showed the
// index.
export const CommitSchema = GitRepoParamSchema.extend({
    message: z.string().min(1).describe("The commit message."),
    stage: GitTargetSchema.refine(oneTarget, ONE_TARGET)
        .optional()
        .describe(
            "What to stage before committing. Leave it out to record the index exactly as it stands; give it an empty object to stage everything first.",
        ),
});
export const DiscardSchema = GitRepoParamSchema.extend(GitTargetSchema.shape)
    .describe("What to throw away. Neither paths nor a scope discards every uncommitted change in the repository.")
    .refine(oneTarget, ONE_TARGET);
// Index-only moves; nothing on disk changes, so neither needs a checkpoint. An empty target means the whole repository
// (`git add -A`, or the entire index).
// `chip` is the reversible form of an origin's move (the Changes panel's origin chips): staging records what the index
// held at every path it moves, and unstaging the same chip writes exactly that back, so a partial `git add -p` or a
// merge's clean result survives one on/off. It names its own target, so it goes alone.
const oneIndexMove = (move: GitTarget & { readonly chip?: string | undefined }): boolean =>
    oneTarget(move) && (move.chip === undefined || (move.paths === undefined && move.scope === undefined));
export const GitIndexMoveSchema = GitRepoParamSchema.extend(GitTargetSchema.shape)
    .extend({
        chip: z
            .string()
            .min(1)
            .optional()
            .describe(
                `Stage one origin's unstaged files (a conversation id, or "${UNATTRIBUTED_ORIGIN}" for the files none landed) so the move can be taken back exactly: unstaging with the same value later restores what the index held at each of those paths before, partial staging included, and leaves alone any path staged differently since or a commit that already took them. Goes without paths or a scope.`,
            ),
    })
    .describe("What to move across the index. Nothing on disk changes either way.")
    .refine(oneIndexMove, { message: "name paths, a scope or a chip, not more than one" });
// Index-only like the moves above: each path leaves the index and stays on disk, where the stage-everything's scratch
// rule (an embedded checkout is scratch) keeps it from coming back. Only an embedded repository's gitlink is taken.
export const GitStopTrackingSchema = GitRepoParamSchema.extend({
    paths: ActionPathsSchema.min(1).describe(
        "The embedded repositories to stop recording, by their repository-relative paths, each one a row whose `repository` is `embedded`.",
    ),
}).describe("Which embedded repositories to stop recording. Their folders stay on disk, untouched.");
// No separate "set upstream" flag: the daemon runs `push -u` exactly when the branch has none yet, which is never
// destructive.
export const PushSchema = GitRepoParamSchema.extend({
    branch: z
        .string()
        .min(1)
        .optional()
        .describe("Which branch to push. Leave it out for the checked-out one. A branch with no upstream yet gets one set on this push."),
});
// A push runs this repo's pre-push hook (minutes of output), unless a restricted conversation could have written it
// (`hooksSkipped`); it streams like `CommandRunSchema`, never held open on the request, since the browser's header deadline
// is seconds.
export const PushRunSchema = CommandRunSchema.extend({
    repo: z.string().describe("The repository this run is about, the same id the routes take."),
    reason: z
        .string()
        .optional()
        .describe("Why not, in git's own words: the last verdict line, for a row that has room for one line. The whole tail is `output`."),
    refusedBy: PushRefusalSchema.optional().describe(
        "Who refused a failed push: this repository's own pre-push hook (what it printed is about the code), the remote (pull first), or the transport (credentials, network: retry). Absent while it runs, for a push that went, and where neither of the last two did and the hook was skipped.",
    ),
    sentBy: PushSentBySchema.optional().describe(
        "What sent it: `push`, a Push pressed in a review, whose presser is asked about a refusal; `backup`, backing up (the back-up rule by itself, or Back up now), whose own status reports a refusal and retries where it can. Absent from a sandbox too old to say.",
    ),
    broughtIn: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "How many commits the remote had gained that this push brought in before going again: a push pressed on a branch whose remote moved on does that by itself, and the files on disk moved with them. Absent when there were none.",
        ),
    stoppedBy: PushStopSchema.optional(),
    hooksSkipped: HooksSkippedSchema.optional().describe(
        "Why this repository's pre-push hook was skipped: a restricted conversation could have written it, and the push runs outside what holds one. `private`: conversations here can be private. `invitee`: someone here is below Full access. Absent when the hook ran, and for a repository that has none.",
    ),
});
export type PushRun = z.infer<typeof PushRunSchema>;
export const GitFileQuerySchema = GitRepoParamSchema.extend({ path: z.string().min(1).describe("The file to read, relative to the repository root.") });
export const GitFileWriteSchema = GitRepoParamSchema.extend({
    path: z.string().min(1).describe("Where to write, relative to the repository root. Missing folders are created."),
    content: z.string().describe("The file's whole new contents."),
});
export const GitFileDiffQuerySchema = GitRepoParamSchema.extend({
    path: z.string().min(1).describe("The file, relative to the repository root."),
    side: GitDiffSideSchema.describe(
        "Which comparison you want. A file that is staged and then edited again has genuinely different answers for each, which is why this is required rather than assumed.",
    ),
});
export const GitStatusSchema = z.object({
    branch: z.string().describe("The checked-out branch."),
    dirty: z.boolean().describe("Whether anything is uncommitted."),
    files: z.array(z.string()).describe("Every path with something pending, staged or not."),
});
export const GitFilesSchema = z.object({
    files: z.array(z.string()).describe("Every path git tracks, relative to the repository root. Ignored and untracked files are not here."),
});
export const GitFileSchema = z.object({
    path: z.string().describe("The path, as asked for."),
    content: z.string().describe("The file's contents as they stand on disk."),
});

// One repo's slice of a workspace-wide action: git cannot span repositories, so a caller fans out into one of these per
// repo.
export const RepoTargetSchema = z
    .object({ repo: z.string().min(1).describe("Which repository.") })
    .extend(GitTargetSchema.shape)
    .refine(oneTarget, ONE_TARGET);
export type RepoTarget = z.infer<typeof RepoTargetSchema>;
export { ChangeStatusSchema, type ChangeStatus, GitChangeSchema, type GitChange, GitlinkKindSchema, type GitlinkKind } from "./git-change.js";
// Where the checked-out branch stands against its remote; every field can legitimately be absent (no remote, unpushed
// branch, detached HEAD). `behind` is only as fresh as the last fetch.
export const GitRemoteStateSchema = z.object({
    remote: z
        .string()
        .optional()
        .describe(
            "The remote this branch pushes to. Absent means none is configured. In a fork with two remotes, pushing to the wrong one succeeds and leaves the count stuck, which is why this says which.",
        ),
    branch: z.string().optional().describe("The checked-out branch. Absent when the repository is on a bare commit, or has no commits yet."),
    // Full ref, e.g. "origin/main".
    upstream: z.string().optional().describe("The branch on the remote this one follows. Absent means the next push will publish it."),
    ahead: z.number().describe("Commits you have that the remote does not."),
    behind: z.number().describe("Commits the remote has that you do not, as of the last fetch. Fetch before trusting it."),
});
export type GitRemoteState = z.infer<typeof GitRemoteStateSchema>;
// One local branch, for the switcher.
export const GitBranchSchema = z.object({
    name: z.string().describe("The branch name."),
    current: z.boolean().describe("Whether this is the one checked out."),
    upstream: z.string().optional().describe("The branch on the remote it follows, if any."),
    ahead: z.number().describe("Commits this branch has that its remote counterpart does not."),
    behind: z.number().describe("Commits its remote counterpart has that it does not."),
    // Distinct from no upstream: the configured one existed and was deleted remotely.
    gone: z
        .boolean()
        .optional()
        .describe(
            "The branch it followed no longer exists on the remote, usually because a merged pull request deleted it. The signal that this one is safe to delete.",
        ),
    at: z.number().describe("When its tip was committed, in milliseconds. Lists are newest first."),
});
export type GitBranch = z.infer<typeof GitBranchSchema>;
// A remote-tracking branch, not GitBranch with optionals: it has no upstream/ahead/behind of its own, and zeros there
// would look like a synced local branch. `remote`/`branch` are `name` pre-split for grouping.
export const GitRemoteBranchSchema = z.object({
    name: z.string().describe("The full name, such as origin/main."),
    remote: z.string().describe("Just the remote part, so a picker can group by it without re-parsing."),
    branch: z.string().describe("Just the branch part."),
    at: z.number().describe("When its tip was committed, in milliseconds, as this repository last saw it."),
});
export type GitRemoteBranch = z.infer<typeof GitRemoteBranchSchema>;
// Locals and remote-tracking branches together, so the switcher never draws a half-populated list from two round trips.
export const GitBranchesSchema = z.object({
    branches: z.array(GitBranchSchema).describe("Branches in this repository."),
    remotes: z
        .array(GitRemoteBranchSchema)
        .describe("Branches on its remotes, as last seen. Sent together with the locals so a switcher never draws a half-filled list."),
});
export type GitBranches = z.infer<typeof GitBranchesSchema>;
// Creates at `start` (sha or ref; absent means HEAD); `checkout` switches to it immediately.
export const GitBranchCreateAtSchema = GitRepoParamSchema.extend({
    name: RefNameSchema.describe("The new branch's name."),
    start: z.string().min(1).optional().describe("Where to start it: a commit or another branch. Leave it out to start from where you are."),
    checkout: z.boolean().optional().describe("Switch to it as well as creating it."),
});
// `force` is the deliberate retry after git refuses to drop an unmerged branch.
export const GitBranchDeleteSchema = GitRepoParamSchema.extend({
    name: RefNameSchema.describe("The branch to delete."),
    force: z
        .boolean()
        .optional()
        .describe("Delete it even though it holds work that was never merged. The deliberate retry after the first attempt refuses."),
});
// A merge/rebase/cherry-pick/revert left stopped on a conflict, never finished or aborted; the daemon's own verbs
// always abort cleanly, so this is only ever something a person or agent left behind in a terminal.
export const GitOperationSchema = z.enum(["merge", "rebase", "cherry-pick", "revert"]);
export type GitOperation = z.infer<typeof GitOperationSchema>;
export const GitOperationStateSchema = z.object({
    repo: z.string().describe("The repository asked about."),
    operation: GitOperationSchema.optional().describe(
        "Which operation the working tree is stuck inside. Absent means it is not stuck at all, which is almost always. While one is present git refuses nearly everything else, and abandoning it is the only way out.",
    ),
});
export type GitOperationState = z.infer<typeof GitOperationStateSchema>;
// Judged by shape alone: the names scratch arrives under are made up fresh every time, so no list of names could hold.
export const ScratchReasonSchema = z
    .enum(["hidden", "byproduct", "checkout", "oversized", "root", "bulk", "secrets"])
    .describe(
        "Why it looks like scratch. A new hidden directory that is not one a project keeps on purpose (like `.github`). A log, dump, backup or editor leftover. A git checkout of its own. A new file past the size source code reaches. A new dotfile at the top of a workspace whose projects are the repositories inside it. A new folder holding more files, or more bytes, than any change a person writes: build output an ignore rule stopped hiding, an unpacked archive, a download. Or an environment file (`.env`, `.env.local`), which holds passwords and keys and so stays on this computer; a template such as `.env.example` is work.",
    );
export type ScratchReason = z.infer<typeof ScratchReasonSchema>;
export const ScratchPathSchema = z.object({
    path: z.string().describe("Relative to its repository. A directory ends in a slash and stands for everything inside it."),
    reason: ScratchReasonSchema,
    files: z.number().optional().describe("How many files it holds. Absent for a checkout of its own, whose contents are not walked."),
    bytes: z.number().optional().describe("Their total size in bytes. Absent exactly when `files` is."),
});
export type ScratchPath = z.infer<typeof ScratchPathSchema>;
// Whether a scratch entry covers `path`: a directory entry everything under it, a file entry only itself.
export const isScratch = (path: string, scratch: readonly Pick<ScratchPath, "path">[]): boolean =>
    scratch.some((entry) => (entry.path.endsWith("/") ? path.startsWith(entry.path) : path === entry.path));
// Apart from scratch, which is left out for its shape: these are left out because the repository says so, and the
// owner usually wants them most (a render in `out/`, a report as a PDF). Build output an ignore rule hides is not one.
export const IgnoredOutputKindSchema = z
    .enum(["new", "changed"])
    .describe("Whether your tree has nothing at this path yet, or holds a different file there that copying would replace.");
export type IgnoredOutputKind = z.infer<typeof IgnoredOutputKindSchema>;
export const IgnoredOutputSchema = z.object({
    path: z.string().describe("Relative to its repository. Always one file, never a directory."),
    kind: IgnoredOutputKindSchema,
    bytes: z.number().describe("Its size in bytes."),
});
export type IgnoredOutput = z.infer<typeof IgnoredOutputSchema>;
// How many ignored outputs one repository lists by name; past it they are only counted, since a turn that ran a build
// can leave tens of thousands.
export const IGNORED_OUTPUTS_LISTED = 200;
// A row of the working-tree review, with the version of its diff: what lets a diff read once stay good until that file moves,
// whatever else in the tree does.
export const WorkingChangeSchema = GitChangeSchema.extend({ revision: ChangeRevisionSchema.optional() });
export type WorkingChange = z.infer<typeof WorkingChangeSchema>;
export const RepoChangesSchema = z.object({
    // The {repo} param the per-repo git routes accept: "root" or a repo id (its root-relative dir).
    repo: z.string(),
    branch: z.string().optional().describe("The checked-out branch. Absent in a repository that has no commits yet."),
    mainBranch: MainBranchSchema,
    // Staging a conflicted path (`git add`) is how you tell git it is resolved.
    conflicted: z
        .array(WorkingChangeSchema)
        .describe(
            "Paths a merge or rebase could not finish. First, because nothing anywhere in this repository can be committed until they are resolved. Held apart from the two lists below, because staged or not is not a question one of these has an answer to.",
        ),
    // Absent means not mid-anything, the case for almost every repo.
    operation: GitOperationSchema.optional().describe(
        "What halted, when something did. This is the sentence that explains the conflicts above and names the way out of them.",
    ),
    // Kept apart because a path can appear on both with different statuses (the classic `MM`); each side's counts
    // describe only its own diff.
    staged: z.array(WorkingChangeSchema).describe("What a plain commit would record right now."),
    unstaged: z
        .array(WorkingChangeSchema)
        .describe(
            "Edits on disk that are not staged, plus untracked files. A path can be in both lists at once with different line counts, which is why they are separate.",
        ),
    // Per side, not one total: which side loses rows first is the daemon's own choice (staged outranks unstaged) and
    // cannot be derived from the lists, so it is stated.
    truncated: z
        .object({
            staged: z.number().describe("Staged changes not listed above."),
            unstaged: z.number().describe("Unstaged changes not listed above."),
        })
        .optional()
        .describe(
            "How many changes were cut from each of the two lists above. A freshly cloned monorepo or a mass delete runs to six figures, which no screen can draw, so past a budget the lists arrive short and this says by how much on each side. Absent means they are complete.",
        ),
    // A subset of `unstaged`'s untracked rows, restated by the entry that covers them rather than flagged per row, since
    // one scratch directory can stand for thousands of files.
    scratch: z
        .array(ScratchPathSchema)
        .optional()
        .describe(
            "Untracked paths that look like scratch. Staging or committing everything leaves them out, while staging one by its own path takes it like any other file. Absent when there are none.",
        ),
    // 0 for `ahead`/`behind` with no remote or no upstream.
    remote: GitRemoteStateSchema.optional().describe("Where this repository stands against its remote."),
    // Keyed by path, not on each change, since one path can appear on two sides with the same origin. Ids only; look up
    // identity in `originAgents`.
    origins: z
        .record(z.string(), z.array(z.string()))
        .optional()
        .describe(
            "Which conversation put each path here, newest first, keyed by path. Only work that went through a merge can appear: edits made in the shared tree, in a terminal, or by a person are simply absent rather than guessed at.",
        ),
    error: z
        .string()
        .optional()
        .describe(
            "Why the repository could not be read at all, in git's own words. A repository left broken by a failed import arrives with empty lists and this set, rather than vanishing from the answer with nothing to act on.",
        ),
});
export type RepoChanges = z.infer<typeof RepoChangesSchema>;
// Display identity for an id in `origins`, carried here rather than looked up in the roster: the roster drops archived
// agents, but a landing outlives them. Read from the same pass as the attribution, so the two cannot disagree.
export const OriginAgentSchema = z.object({
    title: z.string().optional().describe("The conversation's title. Absent for one that never got as far as having a title."),
    provider: AgentProviderSchema.describe("Which model provider it ran on."),
    // Absent means nothing was written, or (see `landedMessageDraft` on the agent's card) it still is; never fall back
    // to guessing a title from the ask.
    landedMessage: LandedMessageSchema.optional().describe(
        "What the merged work did, drafted by the conversation itself. Carried here as well as on its card, because merged lines outlive the card: archiving a finished conversation does not uncommit its work.",
    ),
    landedAt: z
        .number()
        .optional()
        .describe(
            "When its work last reached the workspace (ms epoch). A sandbox that saves landed work by itself does so within seconds, so work still listed long after this is stuck. Absent when no landing time was kept.",
        ),
});
export type OriginAgent = z.infer<typeof OriginAgentSchema>;
// Sandbox-wide and read at response time, not from the memoized scan: a discard waits on its restore point, and a
// press that showed nothing for minutes was pressed again after a reload (2026-11-21).
const runningIn = (what: string, doing: string) =>
    z.array(z.string()).optional().describe(`Repositories with ${what} running right now. The sandbox's answer rather than any one tab's, so a reload, a second window and another device all know. Absent means nothing is ${doing}.`);
// Aggregated review set across every repo (root + every discovered repo).
export const GitChangesSchema = z.object({
    repos: z
        .array(RepoChangesSchema)
        .describe(
            "One entry per repository that has something pending, is out of step with its remote, or could not be read. A clean repository is simply absent.",
        ),
    // An id can still be missing here (a retired retention-sweep entry); the panel keeps its id-shaped fallback rather
    // than reattributing to the user.
    originAgents: z
        .record(z.string(), OriginAgentSchema)
        .optional()
        .describe(
            "Who each conversation named above is, keyed by id, so a caller need not look them up. Absent when nothing in the review can be attributed.",
        ),
    deriving: runningIn("the writers of a land's generated files (queued ones too; a commit waits for them)", "writing generated files"),
    committing: runningIn("a commit", "committing"),
    discarding: runningIn("a discard (its restore point being taken, or the files going)", "being discarded"),
});
export type GitChanges = z.infer<typeof GitChangesSchema>;
// Re-read inside the same lock the commit used, so the caller redraws from here instead of a full rescan. `changes`
// absent follows the scan's own drop rule; merge `originAgents` over what you hold, don't replace it.
export const CommitResultSchema = z.object({
    committed: z.boolean().describe("Whether a commit was actually recorded."),
    changes: RepoChangesSchema.optional().describe(
        "What this repository looks like now, read in the same breath as the commit so a caller can redraw from here instead of asking for a fresh scan. Absent means there is nothing left to show.",
    ),
    originAgents: z
        .record(z.string(), OriginAgentSchema)
        .optional()
        .describe(
            "Who the conversations named in those changes are. Merge it over what you already hold rather than replacing: other repositories still name their own.",
        ),
});
export type CommitResult = z.infer<typeof CommitResultSchema>;
// Repo-relative dir + package name for grouping changed files; distinct from WorkspacePackage (the dependency graph's
// node), a filesystem fact, not a graph position.
export const WorkspaceModuleSchema = z.object({
    dir: z.string().describe("Where the package lives, relative to its repository. Empty when the repository is itself one package."),
    name: z.string().describe("The name the package declares for itself."),
});
export type WorkspaceModule = z.infer<typeof WorkspaceModuleSchema>;
export const RepoModulesSchema = z.object({
    repo: z.string().describe("Which repository."),
    modules: z.array(WorkspaceModuleSchema).describe("Its packages."),
});
export type RepoModules = z.infer<typeof RepoModulesSchema>;
export const WorkspaceModulesSchema = z.object({ repos: z.array(RepoModulesSchema).describe("Every repository with the packages inside it.") });
export type WorkspaceModules = z.infer<typeof WorkspaceModulesSchema>;
// One file an agent touched that still differs from main, plus whether main's working tree already holds it:
// in main's history: accepted, no longer a difference — no row (see `absorbed`).
// in main's tree, uncommitted: `landed: true`.
// taken by the last land and edited in main since (committed or not): `landed: true`, since no land has anything to apply.
// neither (never landed, or landed then discarded): `landed: false` — what "Land now" applies to.
// A landed row stays until committed; that is the only act that retires it.
export const AgentChangeSchema = GitChangeSchema.extend({
    landed: z
        .boolean()
        .describe(
            "Whether your workspace already holds this content. Read from the tree at request time, not from what a land recorded: discard a landed file in the Changes panel and this goes back to false, which is what puts it back under Land now.",
        ),
    revision: ChangeRevisionSchema.optional(),
});
export type AgentChange = z.infer<typeof AgentChangeSchema>;
// One manifest's new dependency names: the file at the delta's anchor against the file as it stands now, so a review
// can say what the project takes on before it lands.
export const AddedDependenciesSchema = z.object({
    path: z.string().describe("The manifest, relative to the repository root, such as video/package.json."),
    added: z
        .array(z.string())
        .describe(
            "The names it declares now and did not declare before, sorted. Only new names: a version bump of a dependency already there is not listed.",
        ),
});
export type AddedDependencies = z.infer<typeof AddedDependenciesSchema>;
// An agent worktree's delta vs its base, deliberately not RepoChanges: no index here, so sharing that shape would force
// an empty `staged` and a staging affordance that cannot work on a worktree nobody checks out.
export const AgentRepoChangesSchema = z.object({
    repo: z.string().describe("Which repository."),
    branch: z.string().optional().describe("The branch this conversation's work sits on."),
    changes: z.array(AgentChangeSchema).describe("What it changed there."),
    // Read from the same tree at the same instant as the rows it groups, so the two cannot disagree.
    modules: z
        .array(WorkspaceModuleSchema)
        .describe(
            "The packages of the tree these changes came from, so a review can group by package. Carried with the changes rather than looked up separately, because a package the conversation has just created exists only in its own copy and the shared tree has never heard of it.",
        ),
    // Absent rather than empty when nothing was added, the common case.
    addedDependencies: z
        .array(AddedDependenciesSchema)
        .optional()
        .describe(
            "Dependencies the changed manifests here declare that they did not before (package.json, pyproject.toml, requirements.txt), one entry per manifest that gained any. The review is where a new dependency is approved: a conversation installs freely in its own copy, and this is what the project takes on if the work lands. Absent when none was added.",
        ),
});
export type AgentRepoChanges = z.infer<typeof AgentRepoChangesSchema>;
// A workspace repo this conversation's copy does not carry, where the copy nonetheless holds files at its path: what a
// turn wrote into a folder that was no checkout of its own, which therefore reached no branch.
export const OutsideCheckoutSchema = z.object({
    repo: z.string().describe("Which repository."),
    reason: z
        .enum(["unborn", "unreadable", "not-carried"])
        .describe(
            "Why the copy does not carry it: `unborn` has no commit yet to start from, and is taken in on the conversation's next turn once it has one; `unreadable` is a repository git cannot read; `not-carried` is one the conversation was set up without, such as a role that names other repositories.",
        ),
    files: z.number().describe("How many files the copy holds at its path. A floor past a thousand, which is where the count stops."),
});
export type OutsideCheckout = z.infer<typeof OutsideCheckoutSchema>;
// The review, plus why the last land refused: a conflict is found when the turn ends but resolved later on this
// surface, so it rides here rather than only in the land response, and refreshes on every land.
export const AgentChangesSchema = z.object({
    repos: z.array(AgentRepoChangesSchema).describe("One entry per repository the conversation touched."),
    // Disambiguates two opposite reasons for an empty list: nothing written, versus everything already committed.
    absorbed: z
        .number()
        .describe(
            "How many of this conversation's files your own history already carries, and which are therefore not listed as differences any more.",
        ),
    conflicts: z
        .array(LandConflictSchema)
        .optional()
        .describe(
            "Why the last merge refused, when one did. Carried here as well as in the merge's own answer, because a conflict is found the moment a turn ends and dealt with hours later on this surface, which would otherwise open with nothing to explain what it promised to resolve.",
        ),
    // On the response, not on a repository's own row: a repository whose branch holds nothing gets no row at all, and
    // that is exactly the case where the conversation did all of its work on the other branch.
    elsewhere: z
        .array(
            z.object({
                repo: z.string().describe("Which repository."),
                branch: z
                    .string()
                    .optional()
                    .describe("The branch its copy is standing on. Absent where it stands on no branch at all, which is a state git allows."),
                carried: z
                    .boolean()
                    .optional()
                    .describe(
                        "Whether everything the conversation committed there has also been copied onto its own branch, so what is listed here and what a merge brings include it. False where a commit would not copy over cleanly. Absent from a sandbox too old to copy it, which never did.",
                    ),
                uncommitted: z
                    .boolean()
                    .optional()
                    .describe("Whether its copy there holds uncommitted changes to tracked files, which no merge brings until they are committed there."),
            }),
        )
        .optional()
        .describe(
            "Repositories whose copy the conversation left standing on a different branch of its own. What is listed for them is this conversation's own branch, onto which each turn copies what it committed on the other branch unless `carried` says it could not.",
        ),
    // Read off the live copy, so a retired one has none: its scratch went with it.
    scratch: z
        .array(
            z.object({
                repo: z.string().describe("Which repository."),
                paths: z.array(ScratchPathSchema).describe("What it keeps out there."),
            }),
        )
        .optional()
        .describe(
            "Untracked files the conversation left in its copy that look like scratch: logs, probe scripts, dumps, a checkout of its own. They are not in the list above and no merge carries them. They stay in its copy until they are included or deleted, and go with the copy when it is archived or retired. Absent when there are none.",
        ),
    // Read off the live copy like scratch, and judged against the main tree as it stands now, so a file already copied
    // over drops out.
    ignored: z
        .array(
            z.object({
                repo: z.string().describe("Which repository."),
                paths: z.array(IgnoredOutputSchema).describe(`What it wrote there, sorted by path, at most ${IGNORED_OUTPUTS_LISTED} of them.`),
                more: z
                    .number()
                    .optional()
                    .describe(
                        "How many more such files it wrote there past the listed ones. A floor, not an exact count, when the copy holds more files than are looked at. Absent when every one is listed.",
                    ),
            }),
        )
        .optional()
        .describe(
            "Files made for a person that the conversation wrote in its copy and the repository's ignore rules exclude, such as a render in `out/` or a report as a PDF, which your tree lacks or holds differently. Only media, documents, tables, archives and installers are listed: what a build regenerates (code, maps, a Cargo `target/` or anything else tagged CACHEDIR.TAG), dependencies, hidden files, logs and dumps never are. No merge carries them and they never enter git; copying one puts it at the same path in your tree. Absent when there are none.",
        ),
    // Read off the live copy like scratch: a retired copy has no holes to read.
    outside: z
        .array(OutsideCheckoutSchema)
        .optional()
        .describe(
            "Repositories of your workspace this conversation's copy does not carry, where it nonetheless wrote files at their path. Nothing written there is on its branch, so no merge brings it; an `unborn` one is taken into the copy, with those files, on the conversation's next turn after its first commit. Absent when there are none.",
        ),
    extensions: LandingExtensionsSchema,
});
export type AgentChanges = z.infer<typeof AgentChangesSchema>;

// The review's `conflicts` alone, re-derived the same way. The whole review also takes a code-only line count per
// file, and on a branch of hundreds of files that count, not the conflict check, is what takes seconds.
export const AgentConflictsSchema = AgentChangesSchema.pick({ conflicts: true });
export type AgentConflicts = z.infer<typeof AgentConflictsSchema>;

// Names scratch exactly as `AgentChanges.scratch` lists it; anything else is refused, so a stale list cannot reach a
// file that was never scratch.
export const AgentScratchSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    repo: z.string().min(1).describe("Which repository of its composition."),
    paths: z
        .array(z.string().min(1))
        .min(1)
        .max(MAX_ACTION_PATHS)
        .describe("Paths exactly as the review lists them under scratch, a directory with its trailing slash."),
});
export type AgentScratch = z.infer<typeof AgentScratchSchema>;

// Names ignored outputs as `AgentChanges.ignored` lists them, one file each; a path that is not one now is refused.
export const AgentIgnoredSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    repo: z.string().min(1).describe("Which repository of its composition."),
    paths: z
        .array(z.string().min(1))
        .min(1)
        .max(MAX_ACTION_PATHS)
        .describe("Paths exactly as the review lists them under ignored, each a file relative to the repository."),
});
export type AgentIgnored = z.infer<typeof AgentIgnoredSchema>;

// Own read (a `git log` per repo), not folded into the review, whose rows are differences against main and these are
// not. A commit CARRIES the work without authoring it: a path is attributed to the newest commit that left it there.
export const AgentHistoryCommitSchema = z.object({
    sha: z.string().describe("The commit."),
    short: z.string().describe("Its abbreviated hash, which is what a reader recognises it by."),
    subject: z.string().describe("Its first line."),
    author: z.string().describe("Who committed it."),
    at: z.number().describe("When it was authored, in milliseconds."),
    changes: z
        .array(GitChangeSchema.extend({ revision: ChangeRevisionSchema.optional() }))
        .describe(
            "The conversation's files that this commit is the newest carrier of, as the conversation changed them. Every file appears under exactly one commit, so these counts add up to the work rather than over-counting a file that history touched twice.",
        ),
});
export type AgentHistoryCommit = z.infer<typeof AgentHistoryCommitSchema>;
export const AgentRepoHistorySchema = z.object({
    repo: z.string().describe("Which repository."),
    commits: z.array(AgentHistoryCommitSchema).describe("The commits carrying this conversation's work there, newest first."),
    // Same reason as the review's rows: a new package lives only in its own copy and is otherwise ungroupable.
    modules: z.array(WorkspaceModuleSchema).describe("The packages of the tree these files came from, so a review can group them by package."),
});
export type AgentRepoHistory = z.infer<typeof AgentRepoHistorySchema>;
export const AgentHistorySchema = z.object({
    repos: z.array(AgentRepoHistorySchema).describe("One entry per repository holding committed work of this conversation."),
    unaccounted: z
        .number()
        .describe(
            "How many of the conversation's absorbed files none of these commits carries. Above zero means its content reached your main line by some other road, so the commits listed are not the whole story.",
        ),
});
export type AgentHistory = z.infer<typeof AgentHistorySchema>;
