import { join } from "node:path";
import type { GitlinkKind } from "@intentic/sandbox-contract/schemas/git/git";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { parseRawRows } from "../changes/changes-porcelain.js";
import { placedCommit } from "./placed-submodule.js";

// A repository recording another one: a gitlink (mode 160000), a pointer to one of the inner repository's commits and
// none of its files. Only a submodule its `.gitmodules` declares is meant to be one; `git add -A` makes one of any
// checkout copied or cloned in (GitHub issue #69), which no clone can fill and whose edits no commit here can take.

export const GITLINK_MODE = "160000";

// The submodules a repository declares in its `.gitmodules`, by path, with the name each goes under: the one way a
// repository says a checkout inside it is meant to be recorded as a gitlink. Read with `git config -f` (git's own parser,
// spaces survive); exit 1 is no .gitmodules or no path in it, an empty map. Any other failure (a .gitmodules git cannot
// parse) throws: read as empty, every submodule it declares would be taken for a stray checkout. `source` is the
// .gitmodules to read where it is not the one in `dir`: a file, or the one a commit holds (`{ blob: "<commit>:.gitmodules" }`);
// a commit without the file throws.
export const submoduleNames = async (
    dir: string,
    git: GitRunner,
    source: { readonly blob: string } | { readonly file: string } = { file: ".gitmodules" },
): Promise<ReadonlyMap<string, string>> => {
    const from = "blob" in source ? ["--blob", source.blob] : ["-f", source.file];
    let listing: string;
    try {
        listing = (await git(dir, ["config", ...from, "-z", "--get-regexp", "^submodule\\..*\\.path$"])).stdout;
    } catch (error) {
        // SAFETY: the git runner rejects with the child's exit status as a numeric `code`; any other shape reads undefined.
        if ((error as { code?: unknown }).code === 1) {
            return new Map();
        }
        throw error;
    }
    // -z entries are "submodule.<name>.path\n<value>", NUL-terminated.
    return new Map(
        listing
            .split("\0")
            .filter((entry) => entry.includes("\n"))
            .map((entry): [string, string] => {
                const key = entry.slice(0, entry.indexOf("\n"));
                return [entry.slice(key.length + 1), key.slice("submodule.".length, -".path".length)];
            }),
    );
};

export const submodulePaths = async (dir: string, git: GitRunner, blob?: string): Promise<Set<string>> =>
    new Set((await submoduleNames(dir, git, blob === undefined ? undefined : { blob })).keys());

// Whether the repository at `dir` declares a gitlink's path as a submodule. A .gitmodules git cannot parse reads every one
// as declared, so nothing takes a declared one out of the index.
const declaredBy = async (dir: string, git: GitRunner): Promise<(path: string) => boolean> => {
    const declared = await submodulePaths(dir, git).catch(() => undefined);
    return (path) => declared === undefined || declared.has(path);
};

// What each of `gitlinks` is to the repository at `dir`.
export const gitlinkKinds = async (dir: string, gitlinks: ReadonlySet<string>, git: GitRunner): Promise<ReadonlyMap<string, GitlinkKind>> => {
    if (gitlinks.size === 0) {
        return new Map();
    }
    const declared = await declaredBy(dir, git);
    return new Map([...gitlinks].map((path) => [path, declared(path) ? "submodule" : "embedded"]));
};

// The declared submodules whose pointer a stage-everything of a conversation's copy just changed only because of the
// conversation's own checkout of the nested repository, which is what stands in that folder. That checkout comes and goes
// with the composition, so its absence is no edit the conversation wrote: a retire removes it before it captures the root
// checkout around it, and a repo that leaves the composition takes it along. A submodule taken out on purpose loses its
// `.gitmodules` entry too and is not listed.
// `moved` adds each pointer that followed the checkout to the commit it stands on: in the workspace root's copy, whose
// submodules are repositories the composition carries, that commit is on the conversation's own branch there, lands
// through it, and is one the main line never holds. Elsewhere a moved pointer is the conversation's edit, unless the
// submodule still stands where it was put (placed-submodule.ts).
// With neither staged, nothing else is read.
export const checkoutPointers = async (dir: string, moved: boolean, git: GitRunner = defaultGit): Promise<string[]> => {
    const { stdout } = await git(dir, ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "--diff-filter=DM"]);
    const changed = parseRawRows(stdout).filter(({ srcMode }) => srcMode === GITLINK_MODE);
    if (changed.length === 0) {
        return [];
    }
    const declared = await declaredBy(dir, git);
    const pointers: string[] = [];
    for (const { path, dstMode } of changed) {
        const checkoutsOwn = dstMode === GITLINK_MODE ? moved || (await standsWherePut(join(dir, path), git)) : !(await pathExists(join(dir, path)));
        if (declared(path) && checkoutsOwn) {
            pointers.push(path);
        }
    }
    return pointers;
};

const standsWherePut = async (submodule: string, git: GitRunner): Promise<boolean> => {
    const placed = await placedCommit(submodule);
    return placed !== undefined && placed === (await git(submodule, ["rev-parse", "HEAD"])).stdout.trim();
};

// The declared submodules HEAD records at `dir`, by path, with the commit each is recorded at.
export const committedPointers = async (dir: string, git: GitRunner = defaultGit): Promise<ReadonlyMap<string, string>> => {
    const declared = [...(await submodulePaths(dir, git))];
    if (declared.length === 0) {
        return new Map();
    }
    const { stdout } = await git(dir, ["ls-tree", "-z", "HEAD", "--", ...declared]);
    return new Map(
        stdout.split("\0").flatMap((entry): [string, string][] => {
            const [, sha, path] = /^160000 commit ([0-9a-f]+)\t(.+)$/su.exec(entry) ?? [];
            return sha === undefined || path === undefined ? [] : [[path, sha]];
        }),
    );
};

// A path Stop tracking will not take: not a gitlink in the index, or one .gitmodules declares.
export class NotEmbeddedRepository extends Error {
    constructor(readonly paths: readonly string[]) {
        super(`not an embedded repository's gitlink: ${paths.join(", ")}`);
    }
}

// The gitlinks of an `ls-files --stage -z` or `ls-tree -z` listing: `<mode> …\t<path>`, NUL-terminated, so a path with
// spaces or newlines parses intact.
const gitlinksIn = (listing: string): string[] =>
    listing
        .split("\0")
        .filter((entry) => entry.startsWith(`${GITLINK_MODE} `))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));

// The gitlinks the index holds under `pathspecs` (at least one: none lists the whole index). `env` names a private
// index (GIT_INDEX_FILE) where the caller stages into one instead of the repo's own.
const indexGitlinks = async (dir: string, pathspecs: readonly string[], git: GitRunner, env?: Readonly<Record<string, string>>): Promise<Set<string>> =>
    new Set(gitlinksIn((await git(dir, ["ls-files", "--stage", "-z", "--", ...pathspecs], env)).stdout));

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

// Commits whose gitlinks are kept, least recently asked first: one per repository a sandbox works in, with room for the
// conversations standing on commits of their own.
const GITLINKS_KEPT = 512;
const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const gitlinksOf = new Map<string, readonly string[]>();

// The gitlinks commit `head` records, anywhere in its tree. `ls-tree -r -d` prints directories and gitlinks, never a file,
// so this stays small however many files the repository holds, where listing the whole index would not. Kept per commit
// (2026-12-22): every capture asks it, and a commit named by its full sha holds the same tree for good, in every
// repository that has it.
export const committedGitlinks = async (dir: string, head: string, git: GitRunner = defaultGit): Promise<readonly string[]> => {
    const gitlinks = gitlinksOf.get(head) ?? gitlinksIn((await git(dir, ["ls-tree", "-r", "-d", "-z", head])).stdout);
    if (COMMIT_NAME.test(head)) {
        gitlinksOf.delete(head);
        gitlinksOf.set(head, gitlinks);
        const [oldest] = gitlinksOf.keys();
        if (gitlinksOf.size > GITLINKS_KEPT && oldest !== undefined) {
            gitlinksOf.delete(oldest);
        }
    }
    return gitlinks;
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
