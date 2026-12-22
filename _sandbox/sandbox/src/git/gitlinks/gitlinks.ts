import { join } from "node:path";
import type { GitlinkKind } from "@intentic/sandbox-contract/schemas/git/git";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";

// A repository recording another one: a gitlink (mode 160000), a pointer to one of the inner repository's commits and
// none of its files. Only a submodule its `.gitmodules` declares is meant to be one; `git add -A` makes one of any
// checkout copied or cloned in (GitHub issue #69), which no clone can fill and whose edits no commit here can take.

// The submodules a repository declares in its `.gitmodules`, by path: the one way a repository says a checkout inside it
// is meant to be recorded as a gitlink. Read with `git config -f` (git's own parser, spaces survive); exit 1 is no
// .gitmodules or no path in it, an empty set. Any other failure (a .gitmodules git cannot parse) throws: read as empty,
// every submodule it declares would be taken for a stray checkout. `blob` reads the one a commit holds
// (`<commit>:.gitmodules`) instead of the one on disk; a commit without the file throws.
export const submodulePaths = async (dir: string, git: GitRunner, blob?: string): Promise<Set<string>> => {
    const source = blob === undefined ? ["-f", ".gitmodules"] : ["--blob", blob];
    let listing: string;
    try {
        listing = (await git(dir, ["config", ...source, "-z", "--get-regexp", "^submodule\\..*\\.path$"])).stdout;
    } catch (error) {
        // SAFETY: the git runner rejects with the child's exit status as a numeric `code`; any other shape reads undefined.
        if ((error as { code?: unknown }).code === 1) {
            return new Set();
        }
        throw error;
    }
    // -z entries are "<key>\n<value>", NUL-terminated.
    return new Set(
        listing
            .split("\0")
            .filter((entry) => entry.includes("\n"))
            .map((entry) => entry.slice(entry.indexOf("\n") + 1)),
    );
};

// What each of `gitlinks` is to the repository at `dir`. A .gitmodules git cannot parse reads every one as a submodule:
// a row then offers nothing that would take a declared one out of the index.
export const gitlinkKinds = async (dir: string, gitlinks: ReadonlySet<string>, git: GitRunner): Promise<ReadonlyMap<string, GitlinkKind>> => {
    if (gitlinks.size === 0) {
        return new Map();
    }
    // allow(silent-catch): an unreadable .gitmodules is answered above, by reading every gitlink as declared.
    const declared = await submodulePaths(dir, git).catch(() => undefined);
    return new Map([...gitlinks].map((path) => [path, declared === undefined || declared.has(path) ? "submodule" : "embedded"]));
};

// The declared submodules a stage-everything just took out of the index only because nothing stands at their path:
// HEAD records each as a gitlink, `.gitmodules` still declares it, and its folder is gone. In a conversation's copy that
// folder is the nested repository's own checkout, which comes and goes with the composition, so its absence is no edit
// the conversation wrote: a retire removes it before it captures the root checkout around it, and a repo that leaves the
// composition takes it along. A submodule taken out on purpose loses its `.gitmodules` entry too and is not listed. A
// .gitmodules git cannot parse reads every one as declared, as gitlinkKinds does. `diff --cached --raw -z` rows are
// `:<src mode> <dst mode> <src sha> <dst sha> D` NUL `<path>` NUL; no staged removal, nothing else read.
export const absentSubmodules = async (dir: string, git: GitRunner = defaultGit): Promise<string[]> => {
    const fields = (await git(dir, ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "--diff-filter=D"])).stdout.split("\0");
    const removed = fields.flatMap((row, index) => {
        const path = fields[index + 1];
        return index % 2 === 0 && row.startsWith(":160000 ") && path !== undefined ? [path] : [];
    });
    if (removed.length === 0) {
        return removed;
    }
    // allow(silent-catch): an unreadable .gitmodules is answered by reading every gitlink as declared.
    const declared = await submodulePaths(dir, git).catch(() => undefined);
    const gone = await Promise.all(removed.map(async (path) => (declared === undefined || declared.has(path)) && !(await pathExists(join(dir, path)))));
    return removed.filter((_, index) => gone[index] === true);
};

// A path Stop tracking will not take: not a gitlink in the index, or one .gitmodules declares.
export class NotEmbeddedRepository extends Error {
    constructor(readonly paths: readonly string[]) {
        super(`not an embedded repository's gitlink: ${paths.join(", ")}`);
    }
}

// The gitlinks the index holds under `pathspecs` (at least one: none lists the whole index). `ls-files --stage -z` prints
// `<mode> <sha> <stage>\t<path>`, NUL-terminated, so a path with spaces or newlines parses intact. `env` names a private
// index (GIT_INDEX_FILE) where the caller stages into one instead of the repo's own.
const indexGitlinks = async (dir: string, pathspecs: readonly string[], git: GitRunner, env?: Readonly<Record<string, string>>): Promise<Set<string>> =>
    new Set(
        (await git(dir, ["ls-files", "--stage", "-z", "--", ...pathspecs], env)).stdout
            .split("\0")
            .filter((entry) => entry.startsWith("160000 "))
            .map((entry) => entry.slice(entry.indexOf("\t") + 1)),
    );

// Takes each embedded repository's gitlink out of the index, a staged removal, leaving its folder on disk as it is; the
// scratch rule (scratch.ts) then keeps every stage-everything from recording it again. All or nothing: a single path
// that is not an embedded gitlink refuses the whole call before the index moves. `update-index --force-remove`, not
// `git rm --cached`, which refuses once the inner repository's HEAD no longer matches the pointer.
export const stopTracking = async (dir: string, paths: readonly string[], git: GitRunner = defaultGit): Promise<void> => {
    // The runner reads every path after `--` literally (literalPathspecs), so a name like `lib[1]` matches only itself.
    const kinds = await gitlinkKinds(dir, await indexGitlinks(dir, paths, git), git);
    const refused = paths.filter((path) => kinds.get(path) !== "embedded");
    if (refused.length > 0) {
        throw new NotEmbeddedRepository(refused);
    }
    await git(dir, ["update-index", "--force-remove", "--", ...paths]);
};

const readCommittedGitlinks = async (dir: string, head: string, git: GitRunner): Promise<readonly string[]> =>
    (await git(dir, ["ls-tree", "-r", "-d", "-z", head])).stdout
        .split("\0")
        .filter((entry) => entry.startsWith("160000 "))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));

// Commits whose gitlinks are kept, least recently asked first: one per repository a sandbox works in, with room for the
// conversations standing on commits of their own.
const GITLINKS_KEPT = 512;
const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const gitlinksOf = new Map<string, readonly string[]>();

// The gitlinks commit `head` records, anywhere in its tree. `ls-tree -r -d` prints directories and gitlinks, never a file,
// so this stays small however many files the repository holds, where listing the whole index would not. Kept per commit
// (2026-12-22): every capture asks it, and a commit named by its full sha holds the same tree for good, in every
// repository that has it. Only for the daemon's own runners, so a caller with one of its own is answered by it.
export const committedGitlinks = async (dir: string, head: string, git: GitRunner = defaultGit): Promise<readonly string[]> => {
    if (!COMMIT_NAME.test(head) || (git !== defaultGit && git !== politeGit)) {
        return readCommittedGitlinks(dir, head, git);
    }
    const kept = gitlinksOf.get(head) ?? (await readCommittedGitlinks(dir, head, git));
    gitlinksOf.delete(head);
    gitlinksOf.set(head, kept);
    for (const oldest of gitlinksOf.keys()) {
        if (gitlinksOf.size <= GITLINKS_KEPT) {
            break;
        }
        gitlinksOf.delete(oldest);
    }
    return kept;
};

// What a stage does to an embedded repository's gitlink among `paths`: stops tracking it, as the Stop tracking button
// does, instead of recording again a pointer no commit can clear. An older save recorded it before the scratch rule kept
// checkouts out (GitHub issue #69), and its row then sat in Changes through every Commit: a gitlink takes the inner
// repository's commit, never the edits in its folder. Only a gitlink whose folder is a checkout on disk: a conversation's
// copy of the repository leaves that folder empty, and a pointer there is nobody's row. A declared submodule is recorded
// as before. No paths, nothing read. Returns the paths taken out.
export const untrackEmbedded = async (
    dir: string,
    paths: readonly string[],
    git: GitRunner = defaultGit,
    env?: Readonly<Record<string, string>>,
): Promise<readonly string[]> => {
    if (paths.length === 0) {
        return [];
    }
    const gitlinks = await indexGitlinks(dir, paths, git, env);
    const kinds = await gitlinkKinds(dir, gitlinks, git);
    const embedded: string[] = [];
    for (const path of gitlinks) {
        if (kinds.get(path) === "embedded" && (await pathExists(join(dir, path, ".git")))) {
            embedded.push(path);
        }
    }
    if (embedded.length > 0) {
        await git(dir, ["update-index", "--force-remove", "--", ...embedded], env);
    }
    return embedded;
};
