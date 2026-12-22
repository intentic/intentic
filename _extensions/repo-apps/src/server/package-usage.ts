import { posix } from "node:path";
import { cachedAsync } from "@intentic/base/held";
import type { WorkspaceDepEdge, WorkspaceDepUsage, WorkspaceGraph } from "@intentic/sandbox-contract/schemas/workspace/workspace-graph";
import { importsOf } from "./import-scan.js";
import { packageFiles, readSources } from "./package-files.js";
import { type PackageManifest, readPackageGraph, readWorkspaceManifests, type WorkspaceManifest } from "./workspace-packages.js";

// What each declared workspace dependency is for, read from the dependent's own files rather than its manifest: a value
// import in a file it ships, only types, only its tests and tooling, a file that names it without importing it (a
// Dockerfile copying its build, a stylesheet reaching its files by path), or nothing at all. The strongest use wins.

// Files that build, test or describe a package rather than ship in it, by path inside the package.
const TOOLING_DIR = /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e|fixtures?|scripts|bench(?:marks?)?|stories|\.storybook)\//;
const TOOLING_FILE = new RegExp(
    [
        String.raw`\.(?:test|spec|testing|stories|bench|e2e)\.[^/]+$`,
        // A build or lint tool's own config, whatever the tool: vite.config.ts, electron.vite.config.ts, tsconfig.app.json.
        String.raw`(?:^|\/)(?:[\w-]+\.)*(?:vite|vitest|eslint|prettier|playwright|astro|tailwind|postcss|svelte|nuxt|next|webpack|rollup|babel|jest|tsup|tsdown|uno|stylelint|knip|electron\.vite)\.config\.[^/]+$`,
        String.raw`(?:^|\/)(?:tsconfig[^/]*\.json|bunfig\.toml|biome\.jsonc?|turbo\.json|layers\.json|\.[^/]+)$`,
    ].join("|"),
);
export const isTooling = (inPackage: string): boolean => TOOLING_DIR.test(inPackage) || TOOLING_FILE.test(inPackage);

// Read for import statements.
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|scss|sass|less|pcss)$/;
// Read only for a sibling's name or path: what packs, configures or runs a package without importing it.
const NAMING = /(?:^|\/)(?:Dockerfile[^/]*|[^/]+\.(?:sh|json|jsonc|ya?ml|toml|html))$/;
// The dependent's own manifest is the declaration being judged, and a lockfile repeats it.
const DECLARATION = /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|bun\.lockb?)$/;

const RANK: Readonly<Record<WorkspaceDepUsage, number>> = { none: 0, tooling: 1, reference: 2, types: 3, code: 4 };
const stronger = (a: WorkspaceDepUsage | undefined, b: WorkspaceDepUsage): WorkspaceDepUsage => (a === undefined || RANK[b] > RANK[a] ? b : a);

interface Sibling {
    readonly name: string;
    readonly dir: string;
}

// The workspace's packages, and which of them each one's manifest declares.
interface Siblings {
    // Longest directory first, so a package nested in another's directory owns its own files.
    readonly byDepth: readonly Sibling[];
    readonly byName: ReadonlyMap<string, Sibling>;
    readonly declaredBy: ReadonlyMap<string, ReadonlySet<string>>;
}

const siblingsOf = (packages: readonly WorkspaceManifest[], edges: readonly WorkspaceDepEdge[]): Siblings => {
    const byDepth = packages.map(({ name, dir }) => ({ name, dir })).toSorted((a, b) => b.dir.length - a.dir.length);
    const declaredBy = new Map<string, Set<string>>();
    for (const { from, to } of edges) {
        (declaredBy.get(from) ?? declaredBy.set(from, new Set()).get(from)!).add(to);
    }
    return { byDepth, byName: new Map(byDepth.map((sibling) => [sibling.name, sibling])), declaredBy };
};

// The package whose directory `path`, a repository-relative one, is or lies in.
const holderOf = ({ byDepth }: Siblings, path: string): Sibling | undefined => byDepth.find(({ dir }) => path === dir || path.startsWith(`${dir}/`));

// The package a specifier lands in: a bare one by its name (`@scope/pkg` or `@scope/pkg/sub`), a relative one by the
// directory it resolves into, from `from`, a repository-relative path.
const landsIn = (siblings: Siblings, from: string, specifier: string): Sibling | undefined => {
    if (specifier.startsWith(".")) {
        return holderOf(siblings, posix.normalize(posix.join(posix.dirname(from), specifier)));
    }
    const parts = specifier.split("/");
    return siblings.byName.get(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!);
};

// Whether `text` names `needle` as a whole token: a name is not part of a longer one (`@x/sdk` in `@x/sdk-node`).
const names = (text: string, needle: string): boolean => {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
        const next = text[at + needle.length];
        if (next === undefined || !/[\w-]/.test(next)) {
            return true;
        }
    }
    return false;
};

// What a dependent does with one sibling it declares, as one of its files (or its scripts) shows it.
interface Use {
    readonly to: string;
    readonly use: WorkspaceDepUsage;
}

// The commands a manifest's `bin` puts on PATH: a string `bin` is named after the package, unscoped.
const commandsOf = (name: string, bin: PackageManifest["bin"]): string[] => {
    if (bin === undefined) {
        return [];
    }
    return typeof bin === "string" ? [name.split("/").at(-1)!] : Object.keys(bin);
};

// A sibling's command named in the dependent's own scripts (`"test": "suites"`) runs it as tooling.
const scriptUses = ({ manifest }: WorkspaceManifest, targets: ReadonlySet<string>, commands: ReadonlyMap<string, readonly string[]>): Use[] => {
    const scripts = Object.values(manifest.scripts ?? {}).join("\n");
    return [...targets].filter((to) => commands.get(to)?.some((command) => names(scripts, command)) === true).map((to) => ({ to, use: "tooling" }));
};

// The declared siblings one of `owner`'s files imports, each by what the import takes from it.
const importUses = (siblings: Siblings, owner: Sibling, targets: ReadonlySet<string>, path: string, text: string): Use[] =>
    importsOf(path, text).flatMap(({ specifier, typeOnly }) => {
        const target = landsIn(siblings, path, specifier);
        return target === undefined || target === owner || !targets.has(target.name) ? [] : [{ to: target.name, use: typeOnly ? "types" : "code" }];
    });

// Whether `text` names a sibling, by name or by path. A path names one only with a slash in it: a one-segment
// directory (`docs`) is any word.
const refersTo = (text: string, { name, dir }: Sibling): boolean => names(text, name) || (dir.includes("/") && names(text, dir));

// Everything one of `owner`'s files does with the siblings `owner` declares: what it imports, and which of the others
// it names. In a tooling file every use is tooling.
const fileUses = (siblings: Siblings, owner: Sibling, targets: ReadonlySet<string>, path: string, text: string): Use[] => {
    const imports = CODE.test(path) ? importUses(siblings, owner, targets, path, text) : [];
    const imported = new Set(imports.map(({ to }) => to));
    const named = [...targets].filter((to) => {
        const sibling = siblings.byName.get(to);
        return sibling !== undefined && !imported.has(to) && refersTo(text, sibling);
    });
    const uses = [...imports, ...named.map((to): Use => ({ to, use: "reference" }))];
    return isTooling(path.slice(owner.dir.length + 1)) ? uses.map(({ to }) => ({ to, use: "tooling" })) : uses;
};

/**
 * Each declared edge's usage, read from the files of every dependent. `packages` are the workspace's manifests;
 * `edges` the declared edges. Returns the edges with `usage` filled.
 */
const withUsage = async (
    repoDir: string,
    packages: readonly WorkspaceManifest[],
    edges: readonly WorkspaceDepEdge[],
): Promise<WorkspaceDepEdge[]> => {
    if (edges.length === 0) {
        return [];
    }
    const siblings = siblingsOf(packages, edges);
    const usage = new Map<string, WorkspaceDepUsage>();
    const note = (from: string, uses: readonly Use[]): void => {
        for (const { to, use } of uses) {
            const key = `${from}>${to}`;
            usage.set(key, stronger(usage.get(key), use));
        }
    };

    const commands = new Map(packages.map(({ name, manifest }) => [name, commandsOf(name, manifest.bin)]));
    for (const dependent of packages) {
        note(dependent.name, scriptUses(dependent, siblings.declaredBy.get(dependent.name) ?? new Set(), commands));
    }

    const dependents = siblings.byDepth.filter(({ name }) => siblings.declaredBy.has(name));
    const files = (
        await packageFiles(
            repoDir,
            dependents.map(({ dir }) => dir),
        )
    ).filter((path) => !DECLARATION.test(path) && (CODE.test(path) || NAMING.test(path)));
    await readSources(repoDir, files, (path, text) => {
        const owner = holderOf(siblings, path);
        const targets = owner === undefined ? undefined : siblings.declaredBy.get(owner.name);
        if (owner !== undefined && targets !== undefined) {
            note(owner.name, fileUses(siblings, owner, targets, path, text));
        }
    });
    return edges.map((edge) => ({ ...edge, usage: usage.get(`${edge.from}>${edge.to}`) ?? "none" }));
};

// A read reads every file of every dependent, a few hundred milliseconds on a large monorepo: one in flight per
// repository, and its answer kept a few seconds, so a view and its refetch on focus share one.
const KEEP_MS = 15_000;
const recent = cachedAsync<string, WorkspaceGraph>({ ttlMs: KEEP_MS });

/** The repository's package graph, each edge with its usage. */
export const readUsedPackageGraph = (repoDir: string): Promise<WorkspaceGraph> =>
    recent.get(repoDir, async () => {
        const manifests = await readWorkspaceManifests(repoDir);
        const declared = await readPackageGraph(repoDir, manifests);
        return { ...declared, edges: await withUsage(repoDir, manifests, declared.edges) };
    });
