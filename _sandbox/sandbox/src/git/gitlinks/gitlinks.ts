import type { GitlinkKind } from "@intentic/sandbox-contract/schemas/git/git";
import { defaultGit, type GitRunner } from "@intentic/base/git";

// A repository recording another one: a gitlink (mode 160000), a pointer to one of the inner repository's commits and
// none of its files. Only a submodule its `.gitmodules` declares is meant to be one; `git add -A` makes one of any
// checkout copied or cloned in (GitHub issue #69), which no clone can fill and whose edits no commit here can take.

// The submodules a repository declares in its `.gitmodules`, by path: the one way a repository says a checkout inside it
// is meant to be recorded as a gitlink. Read with `git config -f` (git's own parser, spaces survive); exit 1 is no
// .gitmodules or no path in it, an empty set. Any other failure (a .gitmodules git cannot parse) throws: read as empty,
// every submodule it declares would be taken for a stray checkout.
export const submodulePaths = async (dir: string, git: GitRunner): Promise<Set<string>> => {
    let listing: string;
    try {
        listing = (await git(dir, ["config", "-f", ".gitmodules", "-z", "--get-regexp", "^submodule\\..*\\.path$"])).stdout;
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

// A path Stop tracking will not take: not a gitlink in the index, or one .gitmodules declares.
export class NotEmbeddedRepository extends Error {
    constructor(readonly paths: readonly string[]) {
        super(`not an embedded repository's gitlink: ${paths.join(", ")}`);
    }
}

// Takes each embedded repository's gitlink out of the index, a staged removal, leaving its folder on disk as it is; the
// scratch rule (scratch.ts) then keeps every stage-everything from recording it again. All or nothing: a single path
// that is not an embedded gitlink refuses the whole call before the index moves. `update-index --force-remove`, not
// `git rm --cached`, which refuses once the inner repository's HEAD no longer matches the pointer.
export const stopTracking = async (dir: string, paths: readonly string[], git: GitRunner = defaultGit): Promise<void> => {
    // The runner reads every path after `--` literally (literalPathspecs), so a name like `lib[1]` matches only itself.
    const listed = (await git(dir, ["ls-files", "--stage", "-z", "--", ...paths])).stdout.split("\0");
    const gitlinks = new Set(listed.filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1)));
    const kinds = await gitlinkKinds(dir, gitlinks, git);
    const refused = paths.filter((path) => kinds.get(path) !== "embedded");
    if (refused.length > 0) {
        throw new NotEmbeddedRepository(refused);
    }
    await git(dir, ["update-index", "--force-remove", "--", ...paths]);
};
