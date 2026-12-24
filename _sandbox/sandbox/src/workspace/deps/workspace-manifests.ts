import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import { parse, YAMLError } from "yaml";

// The workspace packages of a pnpm monorepo, read straight from the filesystem: pnpm-workspace.yaml's globs name package
// dirs, and each dir's package.json names the package and declares its engines and dependencies. Read for dependency
// drift. The package graph the Dependencies view draws is the repo-apps extension's
// (_extensions/repo-apps/src/server), which reads the same file with a reader of its own, since an extension reaches only
// the SDK and @intentic/base.

type PackageManifest = { name?: unknown } & Record<string, unknown>;

// Expands one pnpm glob into repo-relative dirs; a literal dir or trailing `/*` only, `**` skipped, and a missing parent
// expands to nothing. Sorted by name: readdir's order is the filesystem's, so without it which dir keeps a name two claim,
// and the order every reader lists, would vary by host. Negations are the caller's: a `!dir` line must be read with the
// line it excludes from.
const expandGlob = async (repoDir: string, glob: string): Promise<string[]> => {
    if (glob.includes("**")) {
        return [];
    }
    if (!glob.endsWith("/*")) {
        return [glob];
    }
    const prefix = glob.slice(0, -2);
    const entries = (await readdir(join(repoDir, prefix), { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${prefix}/${entry.name}`)
        .toSorted();
};

// A `!dir` line excludes a dir pnpm itself does not install (this repo's two store shells, built by Xcode/Bubblewrap).
// Exact paths only: a glob negation is unknown here and would be wrongly kept.
const negated = (globs: readonly string[]): Set<string> =>
    new Set(globs.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1).replace(/\/+$/, "")));

// One workspace package as its manifest declares it, with its dir.
export interface WorkspaceManifest {
    readonly dir: string;
    readonly name: string;
    readonly manifest: PackageManifest;
}

// The file's globs; none for a file mid-merge (conflict markers), which would otherwise fail every project's status.
const globsOf = (workspaceFile: string): string[] => {
    try {
        const packages: unknown = (parse(workspaceFile) as { packages?: unknown } | undefined)?.packages;
        return Array.isArray(packages) ? packages.filter((glob) => typeof glob === "string") : [];
    } catch (error) {
        if (error instanceof YAMLError) {
            return [];
        }
        throw error;
    }
};

// Off the event loop: a sync walk of this monorepo's manifests measured 2.3 s of the daemon's main thread at boot.
// A dir without a readable, parseable, named package.json isn't a workspace package (matches pnpm's own view); a name
// two dirs claim stays with the first.
export const readWorkspaceManifests = async (repoDir: string): Promise<WorkspaceManifest[]> => {
    const workspaceFile = await readFile(join(repoDir, "pnpm-workspace.yaml"), "utf8").catch(undefinedIfMissing);
    // Every caller must answer for any repo, monorepo or not: no workspace file just means no packages.
    const globs = workspaceFile === undefined ? [] : globsOf(workspaceFile);
    const excluded = negated(globs);
    const expanded = await Promise.all(globs.filter((glob) => !glob.startsWith("!")).map((glob) => expandGlob(repoDir, glob)));
    const dirs = expanded.flat().filter((dir) => !excluded.has(dir));
    // allow(silent-catch): a manifest that cannot be read names no package, as one that does not parse.
    const texts = await Promise.all(dirs.map((dir) => readFile(join(repoDir, dir, "package.json"), "utf8").catch(() => "")));
    const found = new Map<string, WorkspaceManifest>();
    for (const [index, dir] of dirs.entries()) {
        const manifest = parseJsonOr(texts[index] ?? "", undefined) as PackageManifest | null | undefined;
        if (typeof manifest?.name === "string" && !found.has(manifest.name)) {
            found.set(manifest.name, { dir, name: manifest.name, manifest });
        }
    }
    return [...found.values()];
};
