import { computed, ref } from "vue";
import { useSearchOptions } from "../../../models/workspace/search/useSearchOptions";
import { useWorkspaceSearch } from "../../../models/workspace/search/useWorkspaceSearch";

// Explorer search box as state, shared by desktop and mobile (only the chrome differs). Two scopes:
// name → filters the loaded tree client-side, instantly.
// text → literal or regex pattern, case-insensitive unless Aa; marks every occurrence.
// Text searches the daemon and swaps the tree for a match list; `options` (text's switches) persist across both
// explorers and must be shown wherever they apply.
export const useExplorerSearch = () => {
    const filter = ref(``);
    const scope = ref<"name" | "text">(`name`);
    const contentMode = computed(() => scope.value === `text`);

    return {
        filter,
        scope,
        contentMode,
        options: useSearchOptions(),
        results: useWorkspaceSearch(filter, `text`, contentMode),
        // Clears both the query and the scope: a cleared query left in Text would search again on the next keystroke.
        clear: (): void => {
            filter.value = ``;
            scope.value = `name`;
        },
    };
};

export type ExplorerSearch = ReturnType<typeof useExplorerSearch>;

// What a search box reads of it (ExplorerSearchBar.vue): the query, its scope and switches, and whether an answer is on
// its way.
export type ExplorerSearchBox = Pick<ExplorerSearch, `filter` | `scope` | `contentMode` | `options` | `clear`> & {
    readonly results: Pick<ExplorerSearch[`results`], `searching` | `pending`>;
};
