import { fuzzyScore } from "@intentic/base/fuzzy";
import { ARTIFACTS_DIR, isFiledArtifact, pathInArtifacts } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { useSettled } from "@intentic/ui/async";
import { useQuery } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { areaReachable } from "../../../client/sandbox/wake/sandboxAway";
import { keepWithinSandbox, WORKSPACE_SEARCH } from "../../../lib/queryKeys";

// Quick-open's other half: the files agents leave in the artifacts folder (reports, pictures, videos). They stand in no
// tree, since that folder is the sandbox's own and git ignores it, so the daemon is asked for them beside the tree's.
// Whatever project is open: a report belongs to the chat that made it, not to a repository.

const LIMIT = 100;
const DEBOUNCE_MS = 50;
// The daemon's contract takes no shorter query.
const MIN_QUERY = 2;

// What an artifact gives up beside a file of the code that matches as well: enough for a name in the code to come before
// the same name here, not for a folder there that happens to hold the word.
const BEHIND_CODE = 0.05;

/**
 * How well a path matches a quick-open query. An artifact is matched on its path from its own folder, from whichever
 * place the query spells it (`/work/…`, `artifacts/…`): every one of them holds the folder's name.
 */
export const openScore = (query: string, path: string): number | undefined => {
    if (!path.startsWith(ARTIFACTS_DIR)) {
        return fuzzyScore(query, path);
    }
    const score = fuzzyScore(pathInArtifacts(query), path.slice(ARTIFACTS_DIR.length));
    return score === undefined ? undefined : score - BEHIND_CODE;
};

/**
 * One list from the ranked files of the tree and the artifacts, best first and the tree's first where they tie. What the
 * sandbox filed in the folder by itself (page captures, uploads) comes after all of it: there are thousands.
 */
export const withArtifacts = (query: string, files: readonly string[], artifacts: readonly string[]): readonly string[] => {
    const matching = artifacts.filter((path) => openScore(query, path) !== undefined);
    if (matching.length === 0) {
        return files;
    }
    const scoreOf = new Map([...files, ...matching].map((path) => [path, openScore(query, path) ?? 0]));
    const left = matching.filter((path) => !isFiledArtifact(path));
    const known = new Set(matching);
    return [
        ...[...files.filter((path) => !known.has(path)), ...left].toSorted((a, b) => scoreOf.get(b)! - scoreOf.get(a)!),
        ...matching.filter((path) => isFiledArtifact(path)),
    ];
};

export function useArtifactFiles(query: Ref<string>, active: Ref<boolean>) {
    const { reachable } = useSandbox();
    const typed = computed(() => pathInArtifacts(query.value.trim()));
    const settled = useSettled(typed, DEBOUNCE_MS);
    const enabled = computed(() => (reachable.value || areaReachable(`files`)) && active.value && settled.value.length >= MIN_QUERY);
    const input = computed(() => ({ query: settled.value, mode: `files` as const, dir: ARTIFACTS_DIR.slice(0, -1), limit: LIMIT }));
    const key = computed(() => WORKSPACE_SEARCH.of(input.value));
    const answer = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => sandboxRpc.workspace.search(input.value, { signal }),
        enabled,
        // The answer before it stays while the next is on its way; what the longer query no longer matches is left out as it
        // is merged (withArtifacts).
        placeholderData: keepWithinSandbox(key),
    });
    return {
        paths: computed<readonly string[]>(() => (enabled.value ? (answer.data.value?.groups.map((group) => group.path) ?? []) : [])),
        // Whether a file may still turn up for what is typed: worth waiting on before saying there is none.
        waiting: computed(() => active.value && typed.value.length >= MIN_QUERY && (typed.value !== settled.value || (enabled.value && answer.isFetching.value))),
    };
}
