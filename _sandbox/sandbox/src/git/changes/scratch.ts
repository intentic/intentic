import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import type { ScratchPath, ScratchReason } from "@intentic/sandbox-contract/schemas/git/git";
import { STATE_DIR } from "@intentic/constants";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { currentRepos } from "../../workspace/watch/repo-watch.js";
import { materializedPaths } from "./changes-porcelain.js";
import { headSha } from "./changes.js";
import { deletedFromHead, movedBlobPaths, movedFolderPaths } from "../paths/moved-files.js";
import { submodulePaths } from "../gitlinks/gitlinks.js";
import { readOnFeed } from "../feed/checkout-feed.js";

// What a stage-everything leaves out: untracked paths shaped like scratch, judged by shape since the names scratch
// arrives under are invented fresh each time. Only untracked paths are judged; the index is somebody's decision. An
// untracked environment file (`.env`, `.env.local`; isEnvFileName) is left out the same way, so no save, land or backup
// carries its passwords and keys anywhere; a tracked one is the repository's own decision.

// Hidden directories projects keep on purpose; any other new hidden directory is a tool's or an agent's own.
const KEPT_HIDDEN_DIRS = new Set([
    ".agents",
    ".buildkite",
    ".cargo",
    ".changeset",
    ".circleci",
    ".claude",
    ".claude-plugin",
    ".codex",
    ".config",
    ".cursor",
    ".devcontainer",
    ".forgejo",
    ".gemini",
    ".gitea",
    ".githooks",
    ".github",
    ".gitlab",
    ".husky",
    STATE_DIR,
    ".mvn",
    ".opencode",
    ".storybook",
    ".vitepress",
    ".vscode",
    ".well-known",
    ".windsurf",
    ".yarn",
    ".zed",
]);

// Files nobody means to version: logs, process ids, heap and CPU dumps, backups, merge rejects, editor swap files.
const BYPRODUCT_EXTENSIONS = new Set([".bak", ".cpuprofile", ".heapprofile", ".heapsnapshot", ".log", ".orig", ".pid", ".rej", ".swo", ".swp", ".tmp"]);
const BYPRODUCT_NAMES = new Set([".DS_Store", "Thumbs.db"]);

// ENVIRONMENT FILES: `.env`, `.env.local`, `.env.production` and the like hold the passwords and keys a project runs
// with, so an untracked one is left out of every save, and a new one sent to a remote holding values is held
// (git/remote/backup/backup-secrets.ts). The templates a project commits on purpose, names without values, are work: the
// last name segment marks one (`.env.example`, `.env.local.sample`).
const ENV_TEMPLATE_SUFFIXES = new Set(["example", "sample", "template", "dist"]);

/** Whether a file's own name (no directory) is an environment file that is not a template. */
export const isEnvFileName = (name: string): boolean => {
    const lower = name.toLowerCase();
    if (lower !== ".env" && !lower.startsWith(".env.")) {
        return false;
    }
    return !ENV_TEMPLATE_SUFFIXES.has(lower.split(".").at(-1) ?? "");
};

// Whether a file's own name marks it a by-product; shared with the ignored outputs, which leave the same files out.
export const isByproductName = (name: string): boolean => BYPRODUCT_NAMES.has(name) || BYPRODUCT_EXTENSIONS.has(extname(name).toLowerCase());

// Bytes: the size GitHub starts warning at, past which a new file is a dump or a download rather than source.
export const OVERSIZED_BYTES = 50 * 1024 * 1024;

// A wholly new folder past either of these is no change a person wrote: build output an ignore rule stopped hiding (4,992
// files once, 2026-11-21), an unpacked archive, a download. Left out of every stage-everything, so neither Save nor an
// unattended commit puts it into history, and listed as the one row it is rather than as thousands.
export const BULK_FILES = 2_000;
export const BULK_BYTES = 256 * 1024 * 1024;

// Hidden files a workspace root keeps on purpose; any other new one there is scratch, since a root holding repositories
// is no project of its own. Visible files stay work: a report written at the top is often the very thing asked for.
const KEPT_ROOT_FILES = new Set([".editorconfig", ".gitattributes", ".gitignore", ".ignore", ".mcp.json"]);

export interface ScratchScope {
    // The workspace's own repo, which never records another repository: every checkout inside it is scratch. A project
    // repo records one only as a submodule its `.gitmodules` declares; any other is scratch there too, since `add -A`
    // would commit it as a gitlink no clone can fill and no commit can clear (GitHub issue #69).
    readonly root: boolean;
    // That root when its projects are the repositories inside it, so no dotfile new at its top configures one.
    readonly container: boolean;
    // The shared main tree itself, where a new folder past BULK_FILES or BULK_BYTES is nobody's writing. Not a
    // conversation's copy: a big folder an agent made there (fixtures, a vendored library) is its work, and rides its land.
    readonly bulk?: boolean;
}

// `workspaceRoot` is the main tree's root, whichever checkout of `repo` is being captured; `dir`, when given, is that
// checkout, which is the main tree's own when it is the repo's place in the workspace.
export const scratchScopeOf = async (repo: string, workspaceRoot: string, dir?: string): Promise<ScratchScope> => ({
    root: repo === "root",
    container: repo === "root" && (await currentRepos(workspaceRoot)).length > 0,
    bulk: dir !== undefined && resolve(dir) === resolve(repo === "root" ? workspaceRoot : join(workspaceRoot, repo)),
});

// Last segment of a repository-relative path; a directory's trailing slash is not a segment.
const nameOf = (path: string): string => path.replace(/\/$/, "").split("/").at(-1) ?? "";

const topLevel = (path: string): boolean => !path.replace(/\/$/, "").includes("/");

const directoryReason = (path: string): ScratchReason | undefined => {
    const name = nameOf(path);
    return name.startsWith(".") && !KEPT_HIDDEN_DIRS.has(name) ? "hidden" : undefined;
};

const fileReason = (path: string, bytes: number, scope: ScratchScope): ScratchReason | undefined => {
    const name = nameOf(path);
    if (isEnvFileName(name)) {
        return "secrets";
    }
    if (isByproductName(name)) {
        return "byproduct";
    }
    if (bytes > OVERSIZED_BYTES) {
        return "oversized";
    }
    return scope.container && topLevel(path) && name.startsWith(".") && !KEPT_ROOT_FILES.has(name) ? "root" : undefined;
};

// Every directory from `outer` (a wholly new one) down to the one holding `path`, outermost first: all of them new.
const newDirectoriesOn = (outer: string, path: string): string[] => {
    const inner = path.slice(outer.length).replace(/\/$/, "").split("/").slice(0, -1);
    return [outer, ...inner.map((_, index) => `${outer}${inner.slice(0, index + 1).join("/")}/`)];
};

const untracked = async (dir: string, args: readonly string[], git: GitRunner): Promise<string[]> =>
    materializedPaths((await git(dir, ["ls-files", "--others", "--exclude-standard", "-z", ...args])).stdout);

const isDirectoryRow = (path: string): boolean => path.endsWith("/");

// A file that vanished between listing and stat counts as empty rather than failing the read.
const LSTAT_CONCURRENCY = 64;
const sizesOfBounded = async (dir: string, paths: readonly string[]): Promise<Map<string, number>> => {
    const files = paths.filter((path) => !isDirectoryRow(path));
    const results: [string, number][] = [];
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(LSTAT_CONCURRENCY, files.length) }, async () => {
            for (let index = cursor++; index < files.length; index = cursor++) {
                const path = files[index] ?? "";
                const size = (await lstat(join(dir, path)).catch(() => undefined))?.size ?? 0;
                results.push([path, size]);
            }
        }),
    );
    return new Map(results);
};

// The collapsed listing's own rows: a wholly new directory judged by its name, a loose file by its shape. A file under
// a hidden ancestor the project has not committed (`.venv/lib/mod.py` under `.venv/`) is that ancestor's: once one file
// under it is staged, git lists the rest one by one instead of as the collapsed `.venv/`, and judging them as loose
// files would dissolve the rule. Only the loose files are sized; an ancestor's verdict needs no stat.
const judgeOuter = async (
    dir: string,
    outer: readonly string[],
    scope: ScratchScope,
    found: Map<string, ScratchReason>,
    committed: ReadonlySet<string>,
): Promise<void> => {
    const loose: string[] = [];
    for (const path of outer) {
        const owner = isDirectoryRow(path) ? path : scratchAncestorsOf(path, committed)[0];
        const reason = owner === undefined ? undefined : directoryReason(owner);
        if (owner !== undefined && reason !== undefined) {
            found.set(owner, reason);
        } else if (!isDirectoryRow(path)) {
            loose.push(path);
        }
    }
    const sizes = await sizesOfBounded(dir, loose);
    for (const path of loose) {
        const reason = fileReason(path, sizes.get(path) ?? 0, scope);
        if (reason !== undefined) {
            found.set(path, reason);
        }
    }
};

// Every scratch-named (hidden) ancestor directory of `path`, outermost first: `.venv/` and `.venv/.cache/` for
// `.venv/.cache/pkg/mod.py`. Read from the path itself rather than from the collapsed listing, so the verdict holds
// whatever is already in the index.
const hiddenAncestorsOf = (path: string): string[] => {
    const segments = path.replace(/\/$/, "").split("/");
    const ancestors: string[] = [];
    for (let depth = 1; depth < segments.length; depth++) {
        const dir = `${segments.slice(0, depth).join("/")}/`;
        if (directoryReason(dir) !== undefined) {
            ancestors.push(dir);
        }
    }
    return ancestors;
};

// The hidden ancestors of `path` that can own it as scratch: those HEAD does not hold. A hidden directory the project
// versions (`.docker/`, on no keep-list) is its own, and a new file in it is judged one by one like any other; taken for
// scratch, its exclude pathspec would also keep the tracked edits beside that file out of a stage-everything.
const scratchAncestorsOf = (path: string, committed: ReadonlySet<string>): string[] =>
    hiddenAncestorsOf(path).filter((ancestor) => !committed.has(ancestor));

// Which of the hidden directories above the listing's rows HEAD already holds, one ls-tree for all of them. A path
// inside a wholly new directory has no committed ancestor below it, so the collapsed rows' own ancestors are every
// candidate. An unborn HEAD holds none; a git that did not answer throws (headSha) rather than guess a whole tree.
const committedDirs = async (dir: string, outer: readonly string[], git: GitRunner): Promise<ReadonlySet<string>> => {
    const candidates = new Set(outer.flatMap((path) => hiddenAncestorsOf(path)));
    if (candidates.size === 0) {
        return candidates;
    }
    const head = await headSha(dir, git);
    if (head === undefined) {
        return new Set();
    }
    const listed = await git(dir, ["ls-tree", "-z", "--name-only", head, "--", ...[...candidates].map((ancestor) => ancestor.slice(0, -1))]);
    return new Set(materializedPaths(listed.stdout).map((path) => `${path}/`));
};

// The entry holding one path found inside an open new directory: an inner directory by its name, else the path itself.
const insideVerdict = (
    path: string,
    outer: string,
    bytes: number,
    scope: ScratchScope,
    found: ReadonlyMap<string, ScratchReason>,
    committed: ReadonlySet<string>,
): readonly [string, ScratchReason] | undefined => {
    // Every uncommitted hidden ancestor of the path, not only those below `outer`: after one file under `.venv/` is
    // staged, `.venv/` is no longer an open directory of its own, and the rest of its tree must still be its.
    const ancestors = scratchAncestorsOf(path, committed);
    if (ancestors.some((directory) => found.has(directory))) {
        return undefined;
    }
    for (const ancestor of ancestors) {
        const reason = directoryReason(ancestor);
        if (reason !== undefined) {
            return [ancestor, reason];
        }
    }
    // A new directory below `outer` that is not hidden: already judged, its contents go with it.
    const directories = newDirectoriesOn(outer, path).filter((directory) => directory !== path);
    if (directories.some((directory) => found.has(directory))) {
        return undefined;
    }
    const reason = isDirectoryRow(path) ? "checkout" : fileReason(path, bytes, scope);
    return reason === undefined ? undefined : [path, reason];
};

// A project repo's declared submodules are its owner's to record (ScratchScope.root); only read when a checkout turned up.
const dropDeclaredSubmodules = async (dir: string, scope: ScratchScope, found: Map<string, ScratchReason>, git: GitRunner): Promise<void> => {
    const checkouts = [...found].filter(([, reason]) => reason === "checkout").map(([path]) => path);
    if (scope.root || checkouts.length === 0) {
        return;
    }
    // allow(silent-catch): a .gitmodules git cannot parse declares nothing here; leaving a checkout out loses no work.
    const declared = await submodulePaths(dir, git).catch(() => new Set<string>());
    for (const path of checkouts) {
        if (declared.has(path.slice(0, -1))) {
            found.delete(path);
        }
    }
};

// Every ancestor directory prefix of `path`, outermost first (`a/`, `a/b/` for `a/b/c.txt`).
const ancestorDirsOf = (path: string): string[] => {
    const segments = path.replace(/\/$/, "").split("/");
    const dirs: string[] = [];
    let prefix = "";
    for (let index = 0; index < segments.length - 1; index++) {
        prefix += `${segments[index]}/`;
        dirs.push(prefix);
    }
    return dirs;
};

interface Tally {
    files: number;
    bytes: number;
}

const pastBulk = (tally: Tally): boolean => tally.files > BULK_FILES || tally.bytes > BULK_BYTES;

// Files and bytes per key, over the files `keyOf` places.
const tallied = (paths: readonly string[], keyOf: (path: string) => string | undefined, sizes: ReadonlyMap<string, number>): Map<string, Tally> => {
    const totals = new Map<string, Tally>();
    for (const path of paths) {
        const key = keyOf(path);
        if (key !== undefined) {
            const total = totals.get(key) ?? { files: 0, bytes: 0 };
            totals.set(key, { files: total.files + 1, bytes: total.bytes + (sizes.get(path) ?? 0) });
        }
    }
    return totals;
};

// The new folders holding more files or bytes than BULK_FILES or BULK_BYTES, files `moved` there from a deletion in HEAD
// not counted. A folder that received any moved file is never bulk whole: a save would commit the deletion of its old
// place and leave its new one out, the only copy of that code (GitHub issue #76). A wholly new folder inside it still is.
const bulkDirsOf = (
    inside: readonly string[],
    outerOf: (path: string) => string | undefined,
    sizes: ReadonlyMap<string, number>,
    moved: ReadonlySet<string>,
): ReadonlySet<string> => {
    const files = inside.filter((path) => !isDirectoryRow(path));
    const fresh = files.filter((path) => !moved.has(path));
    const receiving = new Set([...moved].map(outerOf));
    const bulk = new Set([...tallied(fresh, outerOf, sizes)].filter(([outer, total]) => !receiving.has(outer) && pastBulk(total)).map(([outer]) => outer));
    if (moved.size === 0) {
        return bulk;
    }
    const withMoved = new Set([...moved].flatMap(ancestorDirsOf));
    // Inside a receiving folder, the outermost folder no moved file sits under.
    const newSubfolder = (path: string): string | undefined => {
        const outer = outerOf(path);
        return outer === undefined || !receiving.has(outer) ? undefined : ancestorDirsOf(path).find((dir) => dir.length > outer.length && dir.startsWith(outer) && !withMoved.has(dir));
    };
    for (const [sub, total] of tallied(fresh, newSubfolder, sizes)) {
        if (pastBulk(total)) {
            bulk.add(sub);
        }
    }
    return bulk;
};

const underBulk = (path: string, outer: string, bulk: ReadonlySet<string>): boolean => {
    if (bulk.size === 0) {
        return false;
    }
    if (bulk.has(outer)) {
        return true;
    }
    return ancestorDirsOf(path).some((dir) => bulk.has(dir));
};

// Inside the new directories no rule took whole. A checkout of its own lists as one `dir/` row git does not descend
// into; a listing too large to read leaves them carried as they are, which is what every capture did before this.
const judgeInside = async (
    dir: string,
    open: readonly string[],
    scope: ScratchScope,
    found: Map<string, ScratchReason>,
    committed: ReadonlySet<string>,
    deletedInHead: () => Promise<ReadonlyMap<string, string>>,
    git: GitRunner,
): Promise<void> => {
    const inside = await untracked(dir, ["--", ...open], git).catch(() => []);
    // Prefix map: for each path, find its outer directory in O(segments) instead of O(open.length). Built once from the
    // open list, which is always short (top-level directories), but the inside list can be huge.
    const prefixSet = new Set(open);
    const outerOf = (path: string): string | undefined => {
        const segments = path.split("/");
        let prefix = "";
        for (let i = 0; i < segments.length - 1; i++) {
            prefix += `${segments[i]}/`;
            if (prefixSet.has(prefix)) {
                return prefix;
            }
        }
        return undefined;
    };
    const sizes = await sizesOfBounded(dir, inside);
    const rawBulk = scope.bulk === true ? bulkDirsOf(inside, outerOf, sizes, new Set()) : new Set<string>();
    let moved: ReadonlySet<string> = new Set();
    let bulk: ReadonlySet<string> = rawBulk;
    if (rawBulk.size > 0) {
        const deleted = await deletedInHead();
        if (deleted.size > 0) {
            moved = await movedFolderPaths(dir, inside, sizes, deleted, git);
            bulk = bulkDirsOf(inside, outerOf, sizes, moved);
        }
    }
    for (const path of inside) {
        const outer = outerOf(path);
        const verdict =
            outer === undefined || moved.has(path) || underBulk(path, outer, bulk)
                ? undefined
                : insideVerdict(path, outer, sizes.get(path) ?? 0, scope, found, committed);
        if (verdict !== undefined) {
            found.set(verdict[0], verdict[1]);
        }
    }
    for (const dirPath of bulk) {
        found.set(dirPath, "bulk");
    }
};

// An oversized file whose exact bytes match a deleted tracked file in HEAD is a moved asset, not new scratch.
const dropMovedOversized = async (
    dir: string,
    found: Map<string, ScratchReason>,
    deletedInHead: () => Promise<ReadonlyMap<string, string>>,
    git: GitRunner,
): Promise<void> => {
    const oversized = [...found].filter(([, reason]) => reason === "oversized").map(([path]) => path);
    if (oversized.length === 0) {
        return;
    }
    const deleted = await deletedInHead();
    for (const path of await movedBlobPaths(dir, oversized, deleted, git)) {
        found.delete(path);
    }
};

// The untracked paths of the checkout at `dir` that no capture stages, one entry per scratch tree, sorted by path.
export const scratchOf = (dir: string, scope: ScratchScope, git: GitRunner = defaultGit): Promise<ScratchPath[]> =>
    readOnFeed(`scratch\u0000${String(scope.root)}\u0000${String(scope.container)}\u0000${String(scope.bulk === true)}`, dir, git, () => readScratch(dir, scope, git));

const readScratch = async (dir: string, scope: ScratchScope, git: GitRunner): Promise<ScratchPath[]> => {
    // Collapsed: a wholly new directory is one row however much it holds, so this stays small over any scratch tree.
    const outer = await untracked(dir, ["--directory", "--no-empty-directory"], git);
    if (outer.length === 0) {
        return [];
    }
    const found = new Map<string, ScratchReason>();
    const committed = await committedDirs(dir, outer, git);
    let deletedPromise: Promise<ReadonlyMap<string, string>> | undefined;
    // allow(silent-catch): a deletion read that fails leaves scratch judgement conservative rather than aborting status.
    const deletedInHead = (): Promise<ReadonlyMap<string, string>> => (deletedPromise ??= deletedFromHead(dir, git).catch(() => new Map()));
    await judgeOuter(dir, outer, scope, found, committed);
    const open = outer.filter((path) => isDirectoryRow(path) && !found.has(path));
    if (open.length > 0) {
        await judgeInside(dir, open, scope, found, committed, deletedInHead, git);
    }
    await dropMovedOversized(dir, found, deletedInHead, git);
    await dropDeclaredSubmodules(dir, scope, found, git);
    return withCounts(dir, found, git);
};

// Files and bytes per entry; a checkout is not walked, and a directory too large to list goes uncounted.
const withCounts = async (dir: string, found: ReadonlyMap<string, ScratchReason>, git: GitRunner): Promise<ScratchPath[]> => {
    const directories = [...found].filter(([path, reason]) => isDirectoryRow(path) && reason !== "checkout").map(([path]) => path);
    const listed = directories.length === 0 ? [] : await untracked(dir, ["--", ...directories], git).catch(() => undefined);
    const sizes = await sizesOfBounded(dir, [...(listed ?? []), ...found.keys()]);
    const counted = (path: string, reason: ScratchReason): ScratchPath => {
        if (reason === "checkout" || (isDirectoryRow(path) && listed === undefined)) {
            return { path, reason };
        }
        const files = isDirectoryRow(path) ? (listed ?? []).filter((file) => file.startsWith(path) && !isDirectoryRow(file)) : [path];
        return { path, reason, files: files.length, bytes: files.reduce((total, file) => total + (sizes.get(file) ?? 0), 0) };
    };
    return [...found].map(([path, reason]) => counted(path, reason)).toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

// Runs a stage-everything with the scratch excluded, git never reading it however large. Through a pathspec file,
// since a scratch list has no argv ceiling; `run` receives the flags to append.
export const withScratchExcluded = async <T>(scratch: readonly ScratchPath[], run: (pathspecArgs: readonly string[]) => Promise<T>): Promise<T> => {
    if (scratch.length === 0) {
        return run([]);
    }
    const specs = await mkdtemp(join(tmpdir(), "intentic-scratch-"));
    try {
        const file = join(specs, "pathspecs");
        await writeFile(file, [".", ...scratch.map((entry) => `:(exclude,literal)${entry.path}`)].join("\0"));
        return await run([`--pathspec-from-file=${file}`, "--pathspec-file-nul"]);
    } finally {
        await rm(specs, { recursive: true, force: true });
    }
};
