import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Services } from "../../composition.js";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";

// THE APP'S OWN WRITES TO TRACKED FILES, COMMITTED AS THEY LAND. The workspace's config files are versioned
// (VERSIONED_STATE_PATHS), and left uncommitted a write to one reads as the owner's own edit: a land touching the same
// file was refused as work only its owner could move, and it took three Accepts, a manual save and a redo to get it
// through. Unlike the `version-landed` rule's commits this does not wait on the owner opting in: the owner never edited
// these files, the app did, so nothing of theirs is swept into history by it.
// Exactly the paths written, never whatever else is dirty or staged, and under the repo lock, so a land queues behind
// it. Best-effort: a workspace whose own `.git` ignores `.intentic` refuses the stage, and the file stays as it was.
// config-write-commits.ts says which writes to the config files are committed; here is the commit they share with an
// AGENTS.md rule the owner approved on a card (needs/kinds/instruction-need.ts), in whichever repository it is.

// The commit itself goes through the git slice rather than an import of git/: every settings page sits above git/ in
// the daemon, and git/ reaches back up to most of them.
export type SettingsVersionHost = Pick<Services, "agentWorktrees" | "git" | "logger"> & {
    // Settings open before the boot is through with the repositories; absent where nothing is booting.
    readonly boot?: Pick<Services["boot"], "isOpen" | "opened"> | undefined;
};

// Whether the file differs from HEAD (staged, unstaged or untracked); true when git cannot say, so a doubt keeps the
// write uncommitted rather than committing somebody's work.
const uncommitted = async (services: SettingsVersionHost, repo: string, path: string, git: GitRunner): Promise<boolean> => {
    try {
        const { stdout } = await git(services.agentWorktrees.mainDir(repo), ["status", "--porcelain", "--untracked-files=all", "--", path]);
        return stdout.trim() !== "";
    } catch {
        // a doubt is the answer here, and the caller acts on it by leaving the write uncommitted
        return true;
    }
};

/**
 * Runs `write` and commits `path` (relative to the main checkout of `repo`) after it, saying whether it did: only when it
 * held nothing uncommitted before, since a file the owner also edits by hand may carry their own unsaved edits, and those
 * are theirs to commit. `write`'s own failure propagates; the commit never throws.
 */
export const versionedRepoWrite = async (
    services: SettingsVersionHost,
    repo: string,
    path: string,
    subject: string,
    write: () => Promise<void>,
    git: GitRunner = defaultGit,
): Promise<boolean> => {
    const theirs = await uncommitted(services, repo, path, git);
    await write();
    return !theirs && (await withRepoCommit(services, repo, git, (_dir, commit) => commit([path], subject)));
};

/** Runs `work` under the repo's lock, handed what commits exactly the paths it names; false when that failed. Never throws. */
export const withRepoCommit = async (
    services: SettingsVersionHost,
    repo: string,
    git: GitRunner,
    work: (dir: string, commit: (paths: readonly string[], subject: string) => Promise<boolean>) => Promise<boolean>,
): Promise<boolean> => {
    try {
        const dir = services.agentWorktrees.mainDir(repo);
        return await services.agentWorktrees.withRepoLock(repo, () =>
            work(dir, (paths, subject) => services.git.commitOnly(dir, paths, subject, AGENT_GIT_AUTHOR, git)),
        );
    } catch (error) {
        services.logger.debug({ err: error, repo }, "settings: a write stays uncommitted");
        return false;
    }
};
