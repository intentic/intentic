import { lstat, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { undefinedIfMissing } from "@intentic/base/errors";
import { STATE_DIR } from "@intentic/constants";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { defaultGit, gitInit, gitStageAll, type GitRunner } from "@intentic/base/git";
import { repoGitDir, rootExcludes, syncRootExcludes } from "../../workspace/layout/git-layout.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { isUnfinished } from "../../workspace/layout/unfinished-checkout.js";
import { detachFromSharedLine } from "../../workspace/layout/worktree-links.js";
import { latchedMainBranch } from "../main-line-lock.js";
import type { WorkspacePaths } from "../../workspace/workspace.js";
import { headSha } from "../changes/changes.js";
import { identity } from "../git.js";
import { commitIndex, stageAll, unstagePaths } from "../changes/changes-index.js";
import { scratchOf, scratchScopeOf } from "../changes/scratch.js";
import { checkoutPointers, committedGitlinks, submodulePaths } from "../gitlinks/gitlinks.js";
import { carrySubmoduleCommits } from "../gitlinks/submodule-store.js";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { convergeSharedConfig } from "./repo-git-dirs.js";
import { ensureLines } from "../../store/plain-files/text-file.js";
import { syncSkillLinkExcludes } from "../../store/git/skill-link-excludes.js";
import { generatedSkillNames } from "../../store/skills/skill-stamp.js";
import { convergeClaudeSkills } from "../../store/skills/claude-skills.js";

// The whole /work workspace under version control, not just nested repos, so root files commit/discard like any repo's.
// Git dir lives on /history; the in-worktree `.git` is a pointer reconverged if deleted. Idempotent: init runs once;
// pointer and excludes reconverge every boot.

// Git-dir config keys only the daemon writes, kept outside /work. `fresh` marks the unborn window the boot seed runs
// in; `baseline` names the commit made after boot convergence.
export const ROOT_FRESH_CONFIG = "intentic.fresh";
export const ROOT_BASELINE_CONFIG = "intentic.baseline";

// Index mode for a nested repo staged as a gitlink. `ls-files --stage -z` prints `<mode> <sha> <stage>\t<path>`,
// NUL-terminated, so paths with spaces or newlines parse intact.
const GITLINK_MODE = "160000 ";
const SYMLINK_MODE = "120000 ";
const trackedGitlinks = async (root: string, git: GitRunner): Promise<string[]> =>
    (await git(root, ["ls-files", "--stage", "-z"])).stdout
        .split("\0")
        .filter((entry) => entry.startsWith(GITLINK_MODE))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));

// Gitlinks the invariant forbids: tracked nested repos minus declared submodules, the user's own and never dropped.
const strayGitlinks = async (root: string, git: GitRunner): Promise<string[]> => {
    const gitlinks = await trackedGitlinks(root, git);
    if (gitlinks.length === 0) {
        return gitlinks;
    }
    const declared = await submodulePaths(root, git);
    return gitlinks.filter((path) => !declared.has(path));
};

// Drops `paths` from root's index and commits the removal via a private index built from HEAD, never touching the
// user's staged index for anything else; the files stay on disk. `added` are files that commit takes as they are on disk,
// the other end of a move. No-op for an empty list, and an unborn HEAD takes the index removal alone, with nothing to
// commit yet.
const untrackCommitted = async (
    root: string,
    gitDir: string,
    paths: readonly string[],
    message: string,
    git: GitRunner,
    added: readonly string[] = [],
): Promise<void> => {
    if (paths.length === 0) {
        return;
    }
    // `update-index --force-remove`, not `git rm --cached`, which refuses once a nested HEAD no longer matches.
    const drop = ["update-index", "--force-remove", "--", ...paths];
    const addMoved = async (env?: Record<string, string>): Promise<void> => {
        if (added.length > 0) {
            await git(root, ["add", "--", ...added], env);
        }
    };
    const head = await headSha(root, git);
    if (head === undefined) {
        await git(root, drop);
        return;
    }
    const index = join(gitDir, "untrack.index");
    const privateIndex = { GIT_INDEX_FILE: index };
    try {
        await git(root, ["read-tree", head], privateIndex);
        await git(root, drop, privateIndex);
        await addMoved(privateIndex);
        const tree = (await git(root, ["write-tree"], privateIndex)).stdout.trim();
        // Equal trees: the paths were only staged, never committed; skip an empty housekeeping commit.
        if (tree !== (await git(root, ["rev-parse", "HEAD^{tree}"])).stdout.trim()) {
            const commit = (await git(root, [...identity(AGENT_GIT_AUTHOR), "commit-tree", tree, "-p", head, "-m", message])).stdout.trim();
            // Old-value guard: if HEAD moved during this run, skip; next boot converges again.
            await git(root, ["update-ref", "HEAD", commit, head]);
        }
    } finally {
        await rm(index, { force: true });
    }
    await git(root, drop);
    await addMoved();
};

// A gitlink that reached root's index (add -f, a race) is dropped and the removal committed. Re-runs every boot;
// no-op once root holds no gitlink.
const untrackNestedRepos = async (root: string, gitDir: string, git: GitRunner): Promise<void> =>
    untrackCommitted(root, gitDir, await strayGitlinks(root, git), "chore: untrack nested repositories", git);

// What root tracks of the skills the daemon generates (skill-stamp.ts): every file of a stamped `.agents/skills/<name>`
// and the per-skill Claude link a tree from before the single link (store/skills/claude-skills.ts) committed beside it.
// A link is only taken while it is a link; a real directory at that name is the owner's.
const trackedGeneratedSkills = async (root: string, git: GitRunner): Promise<string[]> => {
    const names = new Set(await generatedSkillNames(join(root, ".agents", "skills")));
    if (names.size === 0) {
        return [];
    }
    const staged = (await git(root, ["ls-files", "--stage", "-z", "--", ".agents/skills", ".claude/skills"])).stdout.split("\0").filter((entry) => entry !== "");
    return staged.flatMap((entry) => {
        const path = entry.slice(entry.indexOf("\t") + 1);
        const [top, , name, ...rest] = path.split("/");
        if (name === undefined || !names.has(name)) {
            return [];
        }
        if (top === ".agents") {
            return rest.length > 0 ? [path] : [];
        }
        return entry.startsWith(SYMLINK_MODE) && rest.length === 0 ? [path] : [];
    });
};

// Generated skills committed before git was told to leave them alone (the 2026-10-27 change, skill-stamp.ts) leave
// root's index in one housekeeping commit; the excludes, synced before it, keep them from coming back as untracked
// files. Re-runs every boot, a no-op once none is tracked. Best-effort: a HEAD that moved, or a busy index, waits for the
// next boot rather than failing this one.
const untrackGeneratedSkills = async (root: string, gitDir: string, git: GitRunner): Promise<void> => {
    try {
        await untrackCommitted(root, gitDir, await trackedGeneratedSkills(root, git), "chore: untrack skills the sandbox generates", git);
    } catch {
        // housekeeping only; the tracked copies keep working, and the next boot tries again.
    }
};

// THE `.claude/skills` MOVE, COMMITTED (2026-10-28). A tree from before the single link (store/skills/claude-skills.ts)
// tracked a link per skill under `.claude/skills`, and the owner's own skill folders there. Converging it on the main
// tree drops the links and moves those folders to `.agents/skills`, which used to leave the owner a Changes list of
// deletions git would not stage one by one ("beyond a symbolic link") and no idea where they came from. Converged here
// first, so the boot that brings the single link also commits it: once `.claude/skills` is the link, whatever HEAD
// still tracks under it is gone from the tree, and each file that moved out of it is committed at its new path. Re-runs
// every boot, a no-op once HEAD tracks nothing there. Best-effort, as untrackGeneratedSkills is.
const commitClaudeSkillsMove = async (root: string, gitDir: string, git: GitRunner): Promise<void> => {
    try {
        await convergeClaudeSkills(root, { adopt: true });
        if ((await lstat(join(root, ".claude", "skills")).catch(undefinedIfMissing))?.isSymbolicLink() !== true) {
            return;
        }
        const head = await git(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ".claude/skills"])
            .then(({ stdout }) => stdout.split("\0").filter((path) => path.startsWith(".claude/skills/")))
            // an unborn HEAD tracks nothing to drop.
            .catch(() => []);
        if (head.length === 0) {
            return;
        }
        const moved: string[] = [];
        for (const path of head) {
            const target = join(".agents", "skills", path.slice(".claude/skills/".length));
            // A folder there is a skill the old link pointed at, already where it lives; only a moved file is new.
            const found = await lstat(join(root, target)).catch(undefinedIfMissing);
            if (found !== undefined && !found.isDirectory()) {
                moved.push(target);
            }
        }
        await untrackCommitted(root, gitDir, head, "chore(skills): move .claude/skills to the single .agents/skills link", git, moved);
    } catch {
        // housekeeping only; the next boot tries again, and Commit all takes the same change meanwhile.
    }
};

// `--ignore-errors` exits 1 having staged everything it could: a path it could not stage (an unborn nested repo) was
// skipped, and that alone must not abort the capture.
const skippedPaths = (error: unknown): void => {
    if ((error as { code?: unknown }).code !== 1) {
        throw error;
    }
};

// Generated skills the capture just staged that the checkout's HEAD does not track. An agent's worktree holds carried
// copies (conversations/worktrees/generated-skills.ts) that only the shared exclude keeps out of git, and that exclude
// names the main tree's skills as they are NOW: a connection removed while a turn ran unlisted its skill, the
// worktree's copy was staged as new work, and the land brought the removed skill back. A copy HEAD already tracks (a
// branch cut before the skills left git) is the branch's and stays as it is.
const stagedGeneratedSkills = async (dir: string, git: GitRunner): Promise<string[]> => {
    const staged = await trackedGeneratedSkills(dir, git);
    if (staged.length === 0) {
        return staged;
    }
    const head = await git(dir, ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ".agents/skills", ".claude/skills"])
        .then(({ stdout }) => new Set(stdout.split("\0")))
        // an unborn HEAD tracks nothing, so every staged copy is new.
        .catch(() => new Set<string>());
    return staged.filter((path) => !head.has(path));
};

// Whether a capture of this checkout would commit nothing, by one `git status` (2026-12-22). A capture is asked of every
// repository of a conversation, and 93% of the 2,681 a day of lands asked had nothing to land: each still staged the
// whole tree and read the index and HEAD back, five or six processes with every repository's lock held. Asked of git
// itself, never of a kept reading: what this misses is work a land would leave behind.
// The status sees what the capture would: staged, unstaged and untracked paths, and under core.fileMode=true the
// executable bits it records (changes-index.ts recordGainedExecutableBits). Two things it cannot see go the long way:
// a gitlink HEAD already records, which the capture may take out (untrackEmbedded), and an unborn HEAD. So does a
// status git could not answer. `--ignore-submodules=dirty`: edits inside a submodule are never this repository's to commit.
const nothingToCapture = async (dir: string, git: GitRunner): Promise<boolean> => {
    try {
        const status = ["-c", "core.fileMode=true", "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"];
        if ((await git(dir, status)).stdout !== "") {
            return false;
        }
        const head = await headSha(dir, git);
        return head !== undefined && (await committedGitlinks(dir, head, git)).length === 0;
        // a checkout git could not answer for is captured the long way, which fails with git's own reason.
    } catch {
        return false;
    }
};

// What a capture found: `clean` when the checkout held nothing HEAD does not, `committed` when it became a commit, and
// `kept` when what it holds is none a commit takes (scratch, a mirror, a gone submodule) and stays in the tree.
export type RemainderCapture = "clean" | "committed" | "kept";

// Every capture of a checkout's remainder, the main tree's included: all but its scratch (scratch.ts), the root's stray
// gitlinks and newly staged generated skills dropped between staging and commit, no commit hook consulted. `workspaceRoot` is the main tree's root.
// `leave` names paths that stay out of the commit as they are in the tree: a land's, whose own commit is still to come
// (version-landed.ts), so this one cannot take them under another subject.
// `message` may be read off what is about to be committed: it is asked for only once there is something to commit.
// A conversation's copy also keeps the pointer of every declared submodule only its own checkout moved or took away
// (gitlinks.ts checkoutPointers). On 2026-12-21 a landed child's idle checkout was retired: the nested checkout at
// `integra` went first, the capture of the root checkout around it committed the submodule as deleted, and the child's
// branch carried that commit past its landed tip. Its card read ready again, and the land pressed on it refused on
// `integra`, a repository the child never changed. On 2026-12-27 two children that had changed it asked for the same press:
// theirs had committed the pointer moved. In the main tree both are the owner's, so its capture records them.
// Any other repo's submodules are filled from main's (conversations/worktrees/lifecycle/submodules.ts): a pointer the
// conversation moved or added is recorded, the commit it names copied to where main keeps that submodule first (submodule-store.ts).
export const captureWorktreeRemainder = async (
    repo: string,
    dir: string,
    message: string | (() => Promise<string>),
    workspaceRoot: string,
    git: GitRunner = defaultGit,
    leave: readonly string[] = [],
): Promise<RemainderCapture> => {
    // What a cut-off checkout lacks was never written, not deleted, and the rest of it is what HEAD holds.
    if (await isUnfinished(dir)) {
        return "clean";
    }
    // Never onto a line someone else stands on: a conversation's checkout found on the main line or on a branch another
    // checkout holds is detached in place first (worktree-links.ts). The shared checkout itself is never detached.
    const main = repo === "root" ? workspaceRoot : join(workspaceRoot, repo);
    // a repo whose main line cannot be read locks nothing; a branch another checkout holds still counts.
    await detachFromSharedLine(dir, await latchedMainBranch(main, git).catch(() => undefined), git);
    const own = resolve(dir) !== resolve(main);
    if (own && repo !== "root") {
        // Before the first status: git cannot read a checkout holding a submodule its turn has just added.
        await carrySubmoduleCommits({ checkout: dir, main }, git);
    }
    if (await nothingToCapture(dir, git)) {
        return "clean";
    }
    const said = typeof message === "string" ? message : await message();
    const scratch = await scratchOf(dir, await scratchScopeOf(repo, workspaceRoot, dir), git);
    await stageAll(dir, scratch, git).catch(skippedPaths);
    const kept = own ? await checkoutPointers(dir, repo === "root", git) : [];
    // Back to HEAD in the index only: the tree keeps them, uncommitted, for the commit that owes them.
    await unstagePaths(dir, [...leave, ...kept, ...(repo === "root" ? await stagedGeneratedSkills(dir, git) : [])], git);
    if (repo === "root") {
        const gitlinks = await strayGitlinks(dir, git);
        if (gitlinks.length > 0) {
            await git(dir, ["update-index", "--force-remove", "--", ...gitlinks]);
        }
    }
    // commitIndex: the index already holds the removal staging alone wouldn't commit.
    return (await commitIndex(dir, said, AGENT_GIT_AUTHOR, git, "skip")) ? "committed" : "kept";
};

/** captureWorktreeRemainder, for a caller that asks only whether it committed anything. */
export const commitWorktreeRemainder = async (...capture: Parameters<typeof captureWorktreeRemainder>): Promise<boolean> =>
    (await captureWorktreeRemainder(...capture)) === "committed";

const commitEmptyToo = async (dir: string, subject: string, git: GitRunner): Promise<void> => {
    await git(dir, [...identity(AGENT_GIT_AUTHOR), "commit", "-q", "--allow-empty", "-m", subject]);
};

/** A repository's first commit, taking what its folder holds, or an empty one: a born HEAD is the point (project-repo.ts). */
export const bornCommit = async (repo: string, dir: string, subject: string, workspaceRoot: string, git: GitRunner): Promise<void> => {
    if (!(await commitWorktreeRemainder(repo, dir, subject, workspaceRoot, git))) {
        await commitEmptyToo(dir, subject, git);
    }
};

// What a repository made this boot is marked with. The untracked cache keeps repeat status scans stat-cheap.
const markFresh = async (root: string, definitionSeedEligible: boolean, git: GitRunner): Promise<void> => {
    await git(root, ["config", "core.untrackedCache", "true"]);
    if (definitionSeedEligible) {
        await git(root, ["config", ROOT_FRESH_CONFIG, "true"]);
    }
};

// Returns true only when this boot freshly `gitInit`ed the repo; the caller then takes the baseline commit only after
// converging its own /work-owned files, so they land inside it.
export const ensureRootRepo = async (
    workspace: WorkspacePaths,
    historyRoot: string,
    git: GitRunner = defaultGit,
    definitionSeedEligible = true,
): Promise<boolean> => {
    const gitDir = repoGitDir(historyRoot, "root");
    const fresh = !(await pathExists(gitDir));
    if (fresh) {
        await gitInit(workspace.root, gitDir, git);
    } else if (!(await pathExists(join(workspace.root, ".git")))) {
        await writeFile(join(workspace.root, ".git"), `gitdir: ${gitDir}\n`);
    }
    await convergeSharedConfig(workspace.root, git);
    // Exclude list lives in $GIT_DIR/info/exclude, outside /work, and is re-synced before every baseline commit. The
    // generated-skills block first, so the root rewrite carries the current one onto the history scope.
    await syncSkillLinkExcludes(workspace.root);
    await syncRootExcludes(historyRoot, await discoverRepos(workspace.root));
    if (fresh) {
        await markFresh(workspace.root, definitionSeedEligible, git);
        // Nothing is tracked yet, so nothing to untrack.
        return true;
    }
    await untrackNestedRepos(workspace.root, gitDir, git);
    await commitClaudeSkillsMove(workspace.root, gitDir, git);
    await untrackGeneratedSkills(workspace.root, gitDir, git);
    return false;
};

// Appends the daemon's state dir and reference shelf to $GIT_DIR/info/exclude (git's local-only ignores), grown
// rather than rewritten: the user's own excludes live there too. Uses `--git-common-dir`, not `.git`, since the folder
// may itself be a worktree.
const LOCAL_EXCLUDE_NOTE = "# intentic: local workspace state, not project files";
const ensureLocalStateExcluded = async (root: string, git: GitRunner): Promise<void> => {
    const printed = (await git(root, ["rev-parse", "--git-common-dir"])).stdout.trim();
    const gitDir = isAbsolute(printed) ? printed : join(root, printed);
    await ensureLines(join(gitDir, "info", "exclude"), [`/${STATE_DIR}/`, `/${REFERENCE_DIR}/`], { note: LOCAL_EXCLUDE_NOTE });
};

// For a workspace the user owns: an existing repo is left exactly as it stands, no init, no pointer, no index surgery.
// Only a folder that is not yet a repo gets one, in-tree, with excludes written before the baseline commit.
export const ensureLocalRootRepo = async (
    workspace: WorkspacePaths,
    git: GitRunner = defaultGit,
    definitionSeedEligible = true,
): Promise<boolean> => {
    if (await pathExists(join(workspace.root, ".git"))) {
        await ensureLocalStateExcluded(workspace.root, git);
        return false;
    }
    await gitInit(workspace.root, undefined, git);
    // git init created .git/info; the excludes keep discovered nested repos out of the baseline's `add -A`.
    await writeFile(join(workspace.root, ".git", "info", "exclude"), `${rootExcludes(await discoverRepos(workspace.root)).join("\n")}\n`);
    await markFresh(workspace.root, definitionSeedEligible, git);
    return true;
};

// One-time baseline commit, taken after the daemon converges its own /work-owned files so they don't surface as a
// phantom add. `--allow-empty` keeps HEAD born even on an empty workspace.
export const commitRootBaseline = async (workspace: WorkspacePaths, git: GitRunner = defaultGit): Promise<void> => {
    // gitStageAll here: an uncommitted `git init` on arrival would otherwise abort the baseline forever.
    await gitStageAll(workspace.root, git);
    await commitEmptyToo(workspace.root, "Initialize workspace", git);
    const fresh = (await git(workspace.root, ["config", "--get", ROOT_FRESH_CONFIG]).catch(() => undefined))?.stdout.trim() === "true";
    if (fresh) {
        const head = (await git(workspace.root, ["rev-parse", "HEAD"])).stdout.trim();
        await git(workspace.root, ["config", ROOT_BASELINE_CONFIG, head]);
    }
    await git(workspace.root, ["config", "--unset-all", ROOT_FRESH_CONFIG]).catch(() => undefined);
};
