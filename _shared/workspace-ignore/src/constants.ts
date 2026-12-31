import { PUBLIC_DIR, REFERENCE_DIR, STATE_DIR } from "@intentic/constants";
// Browser-safe ignore constants: no node imports, so the platform's browser bundle can import them via the
// `@intentic/workspace-ignore/constants` subpath without pulling in node:fs/node:path. index.ts re-exports these for
// the daemon and layers the node-based .gitignore scope on top.

// Conservative: ambiguous dirs (build, target, vendor, out) are left to .gitignore, not force-grayed here.
const GIT_DIR = ".git";

export const IGNORED_DIRS = new Set([
    "node_modules",
    GIT_DIR,
    ".tmp",
    "dist",
    ".cache",
    ".turbo",
    ".next",
    ".angular",
    ".pnpm-store",
    ".yarn",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".gradle",
]);

// The reserved top-level names themselves live in @intentic/constants beside STATE_DIR, so the parts that only need
// the name (file sync's ignore list) don't take this package's matcher; what lives here is what to DO about them.
export { PUBLIC_DIR, REFERENCE_DIR } from "@intentic/constants";

// Root-relative paths only: both predicates match the first segment, so a repo's own refs/ or public/ subdir stays
// ordinary content. Callers with an absolute path must relativize first (toRelPath).
const isSeparator = (char: string | undefined): boolean => char === "/" || char === "\\";
const firstSegment = (relPath: string): string => {
    let start = 0;
    while (isSeparator(relPath[start])) {
        start++;
    }
    let end = start;
    while (end < relPath.length && !isSeparator(relPath[end])) {
        end++;
    }
    return relPath.slice(start, end);
};
export const isReferencePath = (relPath: string): boolean => firstSegment(relPath) === REFERENCE_DIR;
export const isPublicPath = (relPath: string): boolean => firstSegment(relPath) === PUBLIC_DIR;

// Browser-login profiles are a Chromium user-data dir, thousands of rewritten files; ignored to lazy-load it.
// The group folder name, spelled here since this file takes no node or contract imports; a test pins it.
const BROWSER_PROFILE_GROUP = "local";

/** The folder those profiles are in, for whoever matches it as one path (netd's files, workspace/filesd/files-grants.ts). */
export const BROWSER_PROFILES_DIR = `${STATE_DIR}/${BROWSER_PROFILE_GROUP}/browser`;

export const isBrowserProfilePath = (path: string): boolean => {
    if (!path.includes(STATE_DIR)) {
        return false;
    }
    const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0);
    const i = segments.indexOf(STATE_DIR);
    return i !== -1 && segments[i + 1] === BROWSER_PROFILE_GROUP && segments[i + 2] === "browser";
};

// Agent worktrees are throwaway checkouts; ignored so the walk doesn't duplicate every project in the tree.
const AGENT_WORKTREE_SEGMENTS = [".claude", "worktrees"] as const;

/** The same as one path, which counts wherever its two names follow each other. */
export const AGENT_WORKTREES_DIR = AGENT_WORKTREE_SEGMENTS.join("/");

export const isAgentWorktreePath = (path: string): boolean => {
    if (!path.includes(AGENT_WORKTREE_SEGMENTS[1])) {
        return false;
    }
    const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0);
    return segments.some((segment, i) => segment === AGENT_WORKTREE_SEGMENTS[0] && segments[i + 1] === AGENT_WORKTREE_SEGMENTS[1]);
};

// Prune globs for a content scanner (text-search's walk, a device folder's rg), derived from the same branches
// isIgnored tests so the two can't drift: they prune only what isIgnored rejects.
export const scannerPruneGlobs = (includeIgnored: boolean): string[] =>
    includeIgnored
        ? [`!**/${GIT_DIR}`]
        : [
              ...[...IGNORED_DIRS].map((dir) => `!**/${dir}`),
              // Root-anchored, matching isReferencePath's rule: a bare `!refs` would prune a repo's refs/ at any depth.
              `!/${REFERENCE_DIR}`,
              `!**/${AGENT_WORKTREE_SEGMENTS.join("/")}`,
          ];
