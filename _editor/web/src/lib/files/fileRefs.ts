import { WORKSPACE_ROOT } from "@intentic/constants";
import { artifactPathOf } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { rankRefCandidates, referenceTails } from "@intentic/sandbox-contract/text/path-refs";
import type { WorkspaceTreeEntry, WorkspaceTree } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { SHARED_SCOPE, type ViewScope, workspaceScope } from "../../app/workspaceScope";
import { cachedWorkspaceTree } from "./workspaceTreeCache";

// A file reference is a suffix of the real path, matched against the fetched tree via tail + ranking rules shared with
// the daemon, as the grammar that finds one in words is (@intentic/sandbox-contract/text/files/file-mentions). Free of the
// router and tab singleton, so markdown rendering stays decoupled.

// Workspace tree already fetched by the explorer for one scope, read by containerRoot and resolveInTree; undefined
// until that scope's first fetch lands. One scope's tree only: more than one can be cached at once (workspaceScope), and
// a reference in one conversation's words must never resolve against another copy's files.
const cachedTree = (scope: ViewScope = workspaceScope()): WorkspaceTree | undefined => {
    const data = cachedWorkspaceTree(scope);
    return data?.root === undefined || data.root === `` ? undefined : data;
};

// The tree a reference in `scope` would resolve against right now, as an identity: rendered prose linked against one
// tree is only good while that same tree stands (useMarkdown's parse cache keys on it).
export const fileRefTree = (scope?: ViewScope): WorkspaceTree | undefined => cachedTree(scope);

// Container workspace root. Every copy in one sandbox shares it, so any held tree answers when the scope's own is not;
// where none was fetched yet (a chat opened first, a popped-out one), the root every sandbox image has.
const containerRoot = (scope?: ViewScope): string => (cachedTree(scope) ?? cachedTree() ?? cachedTree(SHARED_SCOPE))?.root ?? WORKSPACE_ROOT;

// Path set + basename→paths map resolveInTree matches against; memoized on the tree object, rebuilt only on refetch.
// Files only, but ignored dirs (node_modules) are indexed too: a dependency's stack frame is worth following.
interface FileIndex {
    readonly paths: ReadonlySet<string>;
    readonly byName: ReadonlyMap<string, string[]>;
}
let indexedFrom: WorkspaceTree | undefined;
let index: FileIndex | undefined;

const buildIndex = (tree: WorkspaceTree): FileIndex => {
    const paths = new Set<string>();
    const byName = new Map<string, string[]>();
    const walk = (entries: readonly WorkspaceTreeEntry[]): void => {
        for (const entry of entries) {
            if (entry.type === `dir`) {
                walk(entry.children ?? []);
                continue;
            }
            paths.add(entry.path);
            const same = byName.get(entry.name);
            if (same === undefined) {
                byName.set(entry.name, [entry.path]);
                continue;
            }
            same.push(entry.path);
        }
    };
    walk(tree.tree);
    return { paths, byName };
};

const fileIndex = (tree: WorkspaceTree): FileIndex => {
    if (indexedFrom !== tree || index === undefined) {
        indexedFrom = tree;
        index = buildIndex(tree);
    }
    return index;
};

// Every file in the already-held tree a reference could mean, most likely first, with no round trip: the path itself
// when it names a real file, else the matches of its longest tail that has any. undefined means "not answered here"
// (the walk is capped; misses fall to the daemon's /workspace/resolve), not "no such file". `scope` names whose tree,
// the Workspace's when absent. A path that spells out the artifacts folder is always the daemon's to answer: the walk
// leaves that folder out, and the tails of a report's path match files of the code it has nothing to do with.
export const matchesInTree = (path: string, scope?: ViewScope): readonly string[] | undefined => {
    const tree = cachedTree(scope);
    if (tree === undefined || artifactPathOf(path) !== undefined) {
        return undefined;
    }
    const { paths, byName } = fileIndex(tree);
    if (paths.has(path)) {
        return [path];
    }
    const candidates = byName.get(path.slice(path.lastIndexOf(`/`) + 1)) ?? [];
    if (candidates.length === 0) {
        return undefined;
    }
    for (const tail of referenceTails(path, tree.root)) {
        const ranked = rankRefCandidates(tail, candidates);
        if (ranked.length > 0) {
            return ranked;
        }
    }
    return undefined;
};

// The one file a reference most likely means in the held tree; undefined as matchesInTree.
export const resolveInTree = (path: string, scope?: ViewScope): string | undefined => matchesInTree(path, scope)?.[0];

// Git diff side prefixes: a/b default, i/w/c/o mnemonicPrefix, 1/2 --no-index; real paths never start this way.
const DIFF_PREFIX = /^[abiwco12]\//;

// Maps a matched path to the root-relative path the editor opens; undefined if it's outside the workspace (a system
// path, or an unmappable root). `scope` is whose copy the reference is about, the Workspace's when absent.
export const toWorkspacePath = (rawPath: string, scope?: ViewScope): string | undefined => {
    const artifact = artifactPathOf(rawPath);
    if (artifact !== undefined) {
        return artifact;
    }
    if (!rawPath.startsWith(`/`)) {
        // Explicit `./` is tool-relative, not a diff side: strip only the `./`; anything else may carry a diff prefix.
        return rawPath.startsWith(`./`) ? rawPath.slice(2) : rawPath.replace(DIFF_PREFIX, ``);
    }
    const root = containerRoot(scope);
    if (rawPath.startsWith(`${root}/`)) {
        return rawPath.slice(root.length + 1);
    }
    // Absolute path under another root (a worktree, a log): maps only if the workspace holds a matching file.
    return resolveInTree(rawPath, scope);
};
