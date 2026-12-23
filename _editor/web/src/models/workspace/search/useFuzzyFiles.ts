import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { Ref } from "vue";
import { computed, ref } from "vue";
import { useArtifactFiles, withArtifacts } from "./artifactFiles";
import { pathRanker } from "./fuzzyPaths";
import { recentFirst } from "./recentFiles";
import { recentFiles } from "./recentFilesStore";
import { type SearchScope, useWorkspaceSearch } from "./useWorkspaceSearch";
import { useSearchOptions } from "./useSearchOptions";
import { useWorkspaceTree } from "../tree/useWorkspaceTree";
import { reachesScope, withinScope } from "../../../app/projectScope";

// Ranked filename matching for quick-open surfaces (Ctrl/Cmd+P palette, chat @-mention picker). Client-ranked by
// default: the tree already holds every visible path and scores fast enough for no debounce. Falls back to the
// daemon's `files` search only for include-ignored or a tree truncated past its 5k cap (daemon sweeps to 100k).
// Either way, files opened recently that the query matches come first (recentFiles.ts).
// Both paths answer within the open project (app/projectScope.ts): here by skipping what is outside it, and on the
// daemon by the `dir` the search route takes. The files agents left in the artifacts folder, which no tree holds, are
// asked of the daemon either way and take their place among the rest (artifactFiles.ts).

const LIMIT = 100;
// The fallback is already rare and server-bound, a tight debounce just coalesces a keystroke burst.
const SERVER_DEBOUNCE_MS = 50;

export function useFuzzyFiles(query: Ref<string>, active: Ref<boolean>) {
    const { tree, rootHidden, error: treeError, isLoading } = useWorkspaceTree();
    const { includeIgnored } = useSearchOptions();

    // Collects non-ignored paths from the eager tree, plus whether any dir is unloaded (`children` undefined), forcing
    // the daemon fallback. Locked entries are skipped whole, not counted as a gap, or every keystroke would fall back.
    const clientTree = computed<{ paths: readonly string[]; cut: boolean }>(() => {
        const paths: string[] = [];
        let cut = false;
        const walk = (nodes: readonly WorkspaceTreeEntry[]): void => {
            for (const node of nodes) {
                if (node.ignored === true || isLockedWorkspacePath(node.path)) {
                    continue;
                }
                if (node.type === `file`) {
                    // The open project's files only (app/projectScope.ts): a file the tree beside this palette cannot
                    // show is not something to offer opening.
                    if (withinScope(node.path)) {
                        paths.push(node.path);
                    }
                    continue;
                }
                // A folder outside the project, and not on the way down to it, is skipped whole — and not counted as a
                // gap either, or one unlisted folder in another project would push every keystroke onto the daemon.
                if (!reachesScope(node.path)) {
                    continue;
                }
                if (node.children === undefined) {
                    cut = true;
                } else {
                    walk(node.children);
                }
            }
        };
        walk(tree.value);
        return { paths, cut };
    });

    // The tree is walked only while the picker is open: every composer holds one of these, and a closed picker walked the
    // whole tree again on every delta the watcher pushed. Closed, nothing it answers is drawn.
    const serverMode = computed(() => includeIgnored.value || rootHidden.value > 0 || (active.value && clientTree.value.cut));
    const scope = ref<SearchScope>(`files`);
    const serverActive = computed(() => active.value && serverMode.value);
    const server = useWorkspaceSearch(query, scope, serverActive, SERVER_DEBOUNCE_MS);

    const artifacts = useArtifactFiles(query, active);

    const trimmed = computed(() => query.value.trim());
    const rank = pathRanker(LIMIT);
    // The shortest query that can produce matches: the daemon's contract floors at 2 chars, client ranking at 1.
    const floor = computed(() => (serverMode.value ? 2 : 1));

    // What a remembered file must be among to be lifted: the tree's files, or what the daemon answered (whose list is not
    // here to check against). Built once per tree, not per keystroke.
    const treeFiles = computed<ReadonlySet<string>>(() => new Set(clientTree.value.paths));

    const paths = computed<readonly string[]>(() => {
        if (!active.value || trimmed.value.length < floor.value) {
            return [];
        }
        const answered = serverMode.value ? server.groups.value.map((group) => group.path) : undefined;
        const files = answered === undefined ? treeFiles.value : new Set(answered);
        const ranked = withArtifacts(trimmed.value, answered ?? rank(trimmed.value, clientTree.value.paths), artifacts.paths.value);
        const left = new Set(artifacts.paths.value);
        return recentFirst(trimmed.value, ranked, recentFiles(), (path) => files.has(path) || left.has(path), LIMIT);
    });

    return {
        paths,
        floor,
        // The artifacts are waited on only while nothing is listed, before saying that nothing is there.
        searching: computed(() => (serverMode.value ? server.searching.value : isLoading.value) || (paths.value.length === 0 && artifacts.waiting.value)),
        pending: computed(() => serverMode.value && server.pending.value),
        truncated: computed(() => serverMode.value && server.truncated.value),
        error: computed(() => (serverMode.value ? server.error.value : treeError.value)),
    };
}
