import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import { undefinedIfMissing } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { type Chore, DAY_MS } from "../../../system/chore-clock.js";
import { walkDirs } from "../../../workspace/layout/dir-walk.js";
import { carries, MAX_LINK_DEPTH } from "../isolation.js";
import { SHELF } from "../mount-table.js";
import { removeQuietly } from "./build-outputs.js";

// INSTALLS AND BUILDS OF REMOVED PACKAGES IN THE MAIN CHECKOUT (2026-12-08). Removing a package deletes its tracked files
// and leaves the ignored ones: the main checkout still held `node_modules` and `dist` for seven packages gone from the
// repo, and every unfenced conversation checkout got them mounted as ghost directories it could neither use nor remove
// (isolation.ts now mounts only into folders a checkout carries). Nothing else ever removes them, so this does.
//
// Only a `node_modules` or `dist` (the build output and installs a turn mirrors, less `.venv`, which is an environment
// rather than one package's) inside a folder git shows nothing for: nothing tracked, nothing untracked that is not
// ignored, and the folder itself not ignored, which would make it somebody's own scratch project rather than a package
// the repo once had. A repository's own top-level installs are never candidates. A folder some conversation checkout
// still carries (a branch cut before the removal) keeps its outputs: that checkout's turns read them through the mirror.
// Nothing else is ever removed, the folder around them included.

const SWEPT = new Set(["node_modules", "dist"]);

export interface OrphanedOutput {
    // The repository the folder belongs to, workspace-relative; "" is the workspace's own.
    readonly repo: string;
    // The package folder that is gone, and the output inside it, both workspace-relative.
    readonly folder: string;
    readonly rel: string;
}

// Every `node_modules` and `dist` below a repository's top level, as deep as a turn mirrors them; the reference shelf is
// not the workspace's, and a nested repository's are judged against that repository.
const outputCandidates = async (main: string): Promise<OrphanedOutput[]> => {
    const repos: string[] = [];
    const found: OrphanedOutput[] = [];
    await walkDirs(main, { maxDepth: MAX_LINK_DEPTH }, async (dir, entries, subdirs) => {
        if (dir.rel === SHELF) {
            return [];
        }
        if (dir.rel === "" || entries.some((entry) => entry.name === ".git")) {
            repos.push(dir.rel);
            return subdirs;
        }
        // The deepest repository holding this folder; a parent is always visited, and recorded, before its children.
        const repo = repos.filter((root) => root === "" || dir.rel.startsWith(`${root}/`)).reduce((a, b) => (b.length > a.length ? b : a));
        for (const entry of entries.filter((candidate) => candidate.isDirectory() && SWEPT.has(candidate.name))) {
            found.push({ repo, folder: dir.rel, rel: `${dir.rel}/${entry.name}` });
        }
        return subdirs;
    });
    return found.toSorted((a, b) => (a.rel < b.rel ? -1 : 1));
};

// Whether git shows nothing for the folder: no tracked file, no untracked one it does not ignore, the folder itself not
// ignored. A git that cannot answer keeps the folder's outputs.
const goneFromRepo = async (main: string, candidate: OrphanedOutput, git: GitRunner = defaultGit): Promise<boolean> => {
    const cwd = join(main, candidate.repo);
    const path = candidate.repo === "" ? candidate.folder : candidate.folder.slice(candidate.repo.length + 1);
    // `check-ignore` exits 1 for a path it does not ignore, which is its answer; a broken git is caught by the listing.
    const ignored = await git(cwd, ["check-ignore", "-q", "--", path]).then(
        () => true,
        () => false,
    );
    if (ignored) {
        return false;
    }
    // `--directory` names an untracked folder once rather than every file in it; `--no-empty-directory` leaves out one
    // holding only ignored files, which is what an orphan's folder is.
    return git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "--directory", "--no-empty-directory", "--", path]).then(
        ({ stdout }) => stdout.trim() === "",
        () => false,
    );
};

export interface OrphanedOutputsDeps {
    // The main checkout, the workspace root.
    readonly main: string;
    // Where every conversation's checkout lives, one root per conversation (worktrees.ts).
    readonly worktreesRoot: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly git?: GitRunner;
    readonly remove?: (path: string) => Promise<void>;
}

// One pass: each candidate judged just before it goes, so a land that brought the package back since the walk keeps it.
export const sweepOrphanedOutputs = async (deps: OrphanedOutputsDeps): Promise<{ removed: string[]; kept: string[]; failed: string[] }> => {
    const removed: string[] = [];
    const kept: string[] = [];
    const failed: string[] = [];
    const remove = deps.remove ?? removeQuietly;
    const candidates = await outputCandidates(deps.main);
    if (candidates.length === 0) {
        return { removed, kept, failed };
    }
    const checkouts = ((await readdir(deps.worktreesRoot, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [])
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(deps.worktreesRoot, entry.name));
    for (const candidate of candidates) {
        if (!(await goneFromRepo(deps.main, candidate, deps.git))) {
            continue;
        }
        const carried = await Promise.all(checkouts.map((checkout) => carries(checkout, candidate.folder)));
        if (carried.includes(true)) {
            kept.push(candidate.rel);
            continue;
        }
        try {
            await remove(join(deps.main, candidate.rel));
            removed.push(candidate.rel);
        } catch {
            failed.push(candidate.rel);
        }
    }
    return { removed, kept, failed };
};

export const orphanedOutputsChore = (deps: OrphanedOutputsDeps): Chore => ({
    name: "main-orphaned-outputs",
    everyMs: DAY_MS,
    run: async () => {
        const pass = await sweepOrphanedOutputs(deps);
        if (pass.failed.length > 0) {
            deps.logger.warn({ failed: pass.failed }, "workspace: some installs or builds of packages gone from the main checkout could not be removed");
        }
        if (pass.removed.length > 0 || pass.kept.length > 0) {
            deps.logger.info(
                { removed: pass.removed, kept: pass.kept },
                "workspace: removed installs and builds of packages gone from the main checkout (kept: ones a conversation's checkout still carries)",
            );
        }
    },
});
