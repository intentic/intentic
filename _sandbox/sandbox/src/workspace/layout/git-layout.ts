import { access, lstat, readFile, stat } from "node:fs/promises";
import { pathExists } from "@intentic/base/fs";
import { join, resolve } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { VERSIONED_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import { undefinedIfMissing } from "@intentic/base/errors";
import { IGNORED_DIRS, PUBLIC_DIR, REFERENCE_DIR } from "@intentic/workspace-ignore";
import { SHARE_DIR } from "@intentic/sandbox-contract/share-paths";
import { keptHiddenBlock } from "../../store/git/kept-hidden-excludes.js";
import { skillLinkExcludeBlock } from "../../store/git/skill-link-excludes.js";
import { textFile } from "../../store/plain-files/text-file.js";

// Where the workspace's git lives and what its root repo leaves out: each repo's real git dir on the history volume,
// and the one exclude list the /work repo and the history root scope share (history/history.ts), so history and the
// Changes review agree.

// git's empty-tree hash; the diff base for a scope's first snapshot (also an unborn HEAD in git/changes.ts).
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// Real git dir for a daemon-created repo, passed to --separate-git-dir so the in-worktree .git is a rewritable pointer.
// Dir name is the URI-encoded repo id, one filesystem entry per (possibly nested) id.
export const repoGitDir = (historyRoot: string, name: string): string => join(historyRoot, "gits", encodeURIComponent(name));

// Secret/junk patterns every scope excludes; uncheckpointed, appended after the carve-outs, so they always win.
const COMMON_PRIVATE_FILES = new Set([".secrets.json", "claude.json"]);
// Written without the trailing slash: a directory-only rule does not match a SYMLINK of that name, and an agent's
// worktree mirrors these dirs in as symlinks. It also matches rootPathIsExcluded below, which has always gone by name.
export const COMMON_EXCLUDES = [".env*", "!.env.example", ...COMMON_PRIVATE_FILES, ...IGNORED_DIRS];

// Executable form of rootExcludes, for a caller with a path rather than a gitignore engine (rejects an incoming tracked
// path before checkout).
const isVersionedStatePath = (path: string): boolean =>
    VERSIONED_STATE_PATHS.some((allowed) => (allowed.endsWith("/") ? path.startsWith(allowed) : path === allowed));

export const rootPathIsExcluded = (path: string, repoIds: readonly string[]): boolean => {
    const segments = path.split("/");
    if (segments.length === 0 || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
        return true;
    }
    if (repoIds.some((id) => path === id || path.startsWith(`${id}/`))) {
        return true;
    }
    if (segments[0] === REFERENCE_DIR || (segments[0] === PUBLIC_DIR && segments[1] === SHARE_DIR)) {
        return true;
    }
    if (segments[0] === STATE_DIR && !isVersionedStatePath(path)) {
        return true;
    }
    return segments.some(
        (segment) => IGNORED_DIRS.has(segment) || (segment.startsWith(".env") && segment !== ".env.example") || COMMON_PRIVATE_FILES.has(segment),
    );
};
// Root scope also excludes every discovered repo dir, /.intentic/ (daemon-internal state), /refs/ (reference shelf) and
// /public/conversations/ (the pages Share publishes, share/share-publish.ts: the daemon writes and removes them, and the
// first one copies the page viewer's hundreds of built files in, which flooded the Changes panel, 2026-12-15); derived
// from the live repo set since repos can appear anywhere under /work.
export const rootExcludes = (repoIds: readonly string[]): string[] => [
    ...repoIds.map((id) => `/${id}/`),
    // Excludes /.intentic's children, not the directory, so the negations below can re-include specific files.
    ...trackedStateExcludes(),
    `/${REFERENCE_DIR}/`,
    `/${PUBLIC_DIR}/${SHARE_DIR}/`,
    ...COMMON_EXCLUDES,
];

// Un-ignores each ancestor of a tracked path then re-excludes its contents, one rung per nesting level: git's
// exclude-directory rule blocks re-inclusion below an excluded dir otherwise.
const trackedStateExcludes = (): string[] => {
    const walkable = new Set<string>();
    for (const path of VERSIONED_STATE_PATHS) {
        const segments = path.replace(/\/$/, "").split("/");
        // Every ancestor from the state dir down to (but not including) the entry itself.
        for (let depth = 1; depth < segments.length; depth++) {
            walkable.add(segments.slice(0, depth).join("/"));
        }
    }
    // Shallowest first: a later rule wins in git, so each level must be opened before the next one is closed.
    const ladder = [...walkable].toSorted((a, b) => a.split("/").length - b.split("/").length);
    return [
        ...ladder.flatMap((dir, index) => (index === 0 ? [`/${dir}/*`] : [`!/${dir}/`, `/${dir}/*`])),
        ...VERSIONED_STATE_PATHS.map((path) => `!/${path}`),
    ];
};

// The files an exclude was last found right by, as they stood: the Changes scan converges every repository's on each
// pass, and reading a dozen files one after another ahead of any status cost over a second of a scan on a busy disk
// (2026-12-22). A directory is told by its inode alone, since git writes inside it all the time. Undefined where one is
// missing, which nothing is remembered by.
const stampOf = async (paths: readonly string[]): Promise<string | undefined> => {
    const told = await Promise.all(
        paths.map(async (path) => {
            const held = await stat(path, { bigint: true }).catch(undefinedIfMissing);
            if (held === undefined) {
                return undefined;
            }
            return held.isDirectory() ? `${held.dev}:${held.ino}` : `${held.dev}:${held.ino}:${held.mtimeNs}:${held.size}`;
        }),
    );
    return told.includes(undefined) ? undefined : told.join(" ");
};

// By history root, the list its two excludes last held and the files they were read from.
const rootConverged = new Map<string, { readonly base: string; readonly stamp: string }>();

// Converges the root exclude list onto both consumers (the /work repo's git dir and the history root scope) so history
// and the Changes review agree; skips a target whose git dir does not exist yet. The two marked blocks the root's own
// file carries (skill links, files kept hidden after a land) survive the rewrite and are copied onto the scope.
export const syncRootExcludes = async (historyRoot: string, repoIds: readonly string[]): Promise<void> => {
    const rootGitDir = repoGitDir(historyRoot, "root");
    const gitDirs = [rootGitDir, join(historyRoot, "scopes", "root.git")];
    const base = `${rootExcludes(repoIds).join("\n")}\n`;
    // Stamped before they are read: a write in between moves the stamp, and the next pass converges again.
    const stamp = await stampOf(gitDirs.map((gitDir) => join(gitDir, "info", "exclude")));
    const held = rootConverged.get(historyRoot);
    if (stamp !== undefined && held?.stamp === stamp && held.base === base) {
        return;
    }
    let blocks = "";
    let wrote = false;
    for (const gitDir of gitDirs) {
        try {
            await access(join(gitDir, "info"));
        } catch {
            continue;
        }
        const target = join(gitDir, "info", "exclude");
        const content = await textFile(target).update((current) => {
            const next = `${base}${gitDir === rootGitDir ? `${keptHiddenBlock(current)}${skillLinkExcludeBlock(current)}` : blocks}`;
            wrote ||= next !== current;
            return next === current ? undefined : next;
        });
        if (gitDir === rootGitDir) {
            blocks = `${keptHiddenBlock(content)}${skillLinkExcludeBlock(content)}`;
        }
    }
    if (stamp === undefined || wrote) {
        rootConverged.delete(historyRoot);
    } else {
        rootConverged.set(historyRoot, { base, stamp });
    }
};

// The heavy-dir patterns that the root repo excludes via COMMON_EXCLUDES; project repos need the same protection,
// but their .gitignore is the owner's business, so the daemon writes to `.git/info/exclude` instead: git reads it for
// every worktree, the main one included, and it never touches the working tree. Only dirs not already ignored are
// appended. Unanchored, at any depth, as COMMON_EXCLUDES is for the root: the trees that grow to 50k files are as often
// nested (`backend/.venv`, `.local/lib/node_modules`, every `__pycache__`) as at the top. Untracked files only, as any
// exclude is: a dependency dir the project chose to commit keeps showing its edits.
const PROJECT_EXCLUDE_NOTE = "# intentic: heavy dependency dirs excluded by default to keep the Changes panel fast.";
// What IGNORED_DIRS grays in the tree but a project may still version, so its own .gitignore keeps the say: a Yarn
// Berry project commits `.yarn/releases` (scratch.ts keeps `.yarn` as work for the same reason), a JavaScript action
// its built `dist/`. An exclude would hide a new file there from status and from a stage-all. `.git` is git's own.
const PROJECT_VERSIONED_DIRS: ReadonlySet<string> = new Set([".git", ".yarn", "dist"]);
export const projectExcludes = (): string[] => [...IGNORED_DIRS].filter((dir) => !PROJECT_VERSIONED_DIRS.has(dir)).map((dir) => `${dir}/`);

// The git dir whose info/exclude a checkout reads. A `.git` file points elsewhere (`--separate-git-dir`, a linked
// worktree), relative to the checkout when not absolute; a linked worktree's own dir names, in `commondir`, the shared
// one git actually reads info/exclude from. A `.git` directory is the git dir itself, a missing one no repo (which the
// caller skips), and a missing `commondir` a git dir that is its own common dir.
const excludeGitDir = async (dir: string): Promise<string> => {
    const dotGit = join(dir, ".git");
    const pointer = (await lstat(dotGit).catch(undefinedIfMissing))?.isFile() === true ? await readFile(dotGit, "utf8") : undefined;
    const named = pointer?.match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
    const gitDir = named === undefined ? dotGit : resolve(dir, named);
    const common = (await readFile(join(gitDir, "commondir"), "utf8").catch(undefinedIfMissing))?.trim();
    return common === undefined || common === "" ? gitDir : resolve(gitDir, common);
};

// Every pattern a build of this file may have written under the note: the block it owns is the run of these right
// after it, so an owner's own line below the block ends it rather than being taken for one of ours.
const WRITABLE_PATTERNS: ReadonlySet<string> = new Set([...IGNORED_DIRS].map((dir) => `${dir}/`));

// Where the note and the patterns under it sit in the file's rows, end exclusive; undefined with no note.
const noteBlock = (rows: readonly string[]): { readonly at: number; readonly end: number } | undefined => {
    const at = rows.findIndex((row) => row.trim() === PROJECT_EXCLUDE_NOTE);
    if (at === -1) {
        return undefined;
    }
    let end = at + 1;
    while (end < rows.length && WRITABLE_PATTERNS.has(rows[end]?.trim() ?? "")) {
        end += 1;
    }
    return { at, end };
};

// `current` with the block under PROJECT_EXCLUDE_NOTE made exactly `lines`, less any the owner's own rows already hold:
// a pattern added since is written, one dropped since (an earlier build also excluded `dist/` and `.yarn/`) removed.
// Without the note the block is appended; the owner's rows around it are kept as they are.
export const convergedExclude = (current: string, lines: readonly string[]): string => {
    const rows = current === "" ? [] : current.replace(/\n$/u, "").split("\n");
    const block = noteBlock(rows);
    const before = block === undefined ? rows : rows.slice(0, block.at);
    const after = block === undefined ? [] : rows.slice(block.end);
    const held = new Set([...before, ...after].map((row) => row.trim()));
    const ours = lines.filter((line) => !held.has(line));
    const converged = [...before, ...(ours.length === 0 ? [] : [PROJECT_EXCLUDE_NOTE, ...ours]), ...after];
    return converged.length === 0 ? "" : `${converged.join("\n")}\n`;
};

// By checkout, the exclude its git reads and the files it was last found right by.
const projectConverged = new Map<string, { readonly target: string; readonly stamp: string }>();

// Converges one project repo's info/exclude onto the heavy-dir list. Asked by the scan ahead of each repo's own status,
// so a fresh clone's panel never sees its node_modules as 12k changes; answered by two stats while neither the `.git`
// it is reached through nor the exclude itself has moved since it was last found right.
export const syncProjectExclude = async (dir: string): Promise<void> => {
    const dotGit = join(dir, ".git");
    const held = projectConverged.get(dir);
    if (held !== undefined && (await stampOf([dotGit, held.target])) === held.stamp) {
        return;
    }
    projectConverged.delete(dir);
    const gitDir = await excludeGitDir(dir);
    if (!(await pathExists(join(gitDir, "info")))) {
        return;
    }
    const target = join(gitDir, "info", "exclude");
    // Stamped before it is read, as the root's is.
    const stamp = await stampOf([dotGit, target]);
    let wrote = false;
    await textFile(target).update((current) => {
        const next = convergedExclude(current, projectExcludes());
        wrote = next !== current;
        return wrote ? next : undefined;
    });
    if (stamp !== undefined && !wrote) {
        projectConverged.set(dir, { target, stamp });
    }
};
