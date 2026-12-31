import { t } from "@intentic/ui/i18n";
import type { WorkspaceSearchGroup, WorkspaceSearchMode, WorkspaceSearchResult } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { useInfiniteQuery } from "@tanstack/vue-query";
import type { Ref } from "vue";
import { useSettled } from "@intentic/ui/async";
import { computed } from "vue";
import { type ProcedureInput, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { firstTextPages, streamingPages } from "./streamedSearch";
import { useSearchOptions } from "./useSearchOptions";
import { isShared, workspaceDir, workspaceView } from "../../../app/workspaceScope";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { areaReachable } from "../../../client/sandbox/wake/sandboxAway";
import { keepWithinSandbox, WORKSPACE_SEARCH } from "../../../lib/queryKeys";

// Search over /work via the sandbox daemon (workspace.search). Two scopes, two verbs:
// text → the daemon's `find` (ripgrep): one literal/regex pattern, phrase-matched, case-insensitive unless Aa.
// files → the daemon's `files`: fuzzy over paths only, the quick-open fallback (useFuzzyFiles).
// An `include` field carries VSCode's files-to-include glob straight to the daemon for either scope. Results are
// grouped by file, paginated (`loadMore`), debounced, abort-cancelled, and keep previous data on screen mid-refinement.
// A text search's first page streams (streamedSearch.ts): the files found so far show while the daemon is still reading
// the tree, and the finished page replaces them.
// Every search is confined to the open project, when one is (app/projectScope.ts), so the counts and the pages describe
// the same body of files the tree beside them lists.
export type SearchScope = "text" | "files";

const VERB: Record<SearchScope, NonNullable<WorkspaceSearchMode>> = { text: `find`, files: `files` };

// Shared by every search box on the page, so the one answer that says the stream route is missing holds for them all.
const firstTextPage = firstTextPages({
    stream: (input, signal) => sandboxRpc.workspace.searchStream(input, { signal }),
    search: (input, signal) => sandboxRpc.workspace.search(input, { signal }),
});

// The project a search's key asked in (its input, before the sandbox that ends every key), when it named one.
const dirOf = (key: readonly unknown[]): unknown => {
    const input = key.at(-2);
    return typeof input === `object` && input !== null && `dir` in input ? input.dir : undefined;
};

const hitsOf = (groups: readonly WorkspaceSearchGroup[]): number => groups.reduce((sum, group) => sum + group.hits.length, 0);

export function useWorkspaceSearch(filter: Ref<string>, scope: SearchScope, active: Ref<boolean>, debounceMs = 150) {
    const { reachable } = useSandbox();
    const { includeIgnored, useRegex, matchCase, wholeWord, include } = useSearchOptions();
    const { pageOf, foundFor } = streamingPages(firstTextPage, (search, signal) => sandboxRpc.workspace.search(search, { signal }));

    // Both fields are typed a character at a time, so both wait out the same burst before a search goes out.
    const debounced = useSettled(filter, debounceMs, { trim: true });
    const debouncedInclude = useSettled(include, debounceMs, { trim: true });

    // The daemon rejects queries under 2 chars (contract's min length); short input just disables the query.
    const enabled = computed(() => (reachable.value || areaReachable(`files`)) && active.value && debounced.value.length >= 2);
    // Only `text` reads the match switches, `files` has no pattern to apply them to.
    const input = computed(() => {
        const search: ProcedureInput<`workspace.search`> = { query: debounced.value, mode: VERB[scope] };
        // The open project narrows this the way it narrows the tree beside it (app/projectScope.ts): a hit the reader
        // cannot reach from the tree they are looking at is not an answer. A prefix, not a glob, so a typed `include`
        // still applies on top of it.
        if (workspaceDir.value !== ``) {
            search.dir = workspaceDir.value;
        }
        if (includeIgnored.value) {
            search.includeIgnored = `true`;
        }
        // Files to ask, in VSCode's glob grammar; scopes both text and file search equally.
        if (debouncedInclude.value !== ``) {
            search.include = debouncedInclude.value;
        }
        if (scope === `text`) {
            // `find` takes a rust regex; with `.*` off the query is literal text (rg -F), dots and parens included.
            if (!useRegex.value) {
                search.literal = `true`;
            }
            if (matchCase.value) {
                search.caseSensitive = `true`;
            }
            if (wholeWord.value) {
                search.word = `true`;
            }
        }
        return search;
    });
    // Every switch is in the key: flipping one is a different search, and its previous answer stays cached.
    const key = computed(() => WORKSPACE_SEARCH.of(input.value));
    const query = useInfiniteQuery({
        queryKey: key,
        queryFn: ({ pageParam, signal }) => pageOf(input.value, pageParam, signal),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last: WorkspaceSearchResult) => last.cursor,
        enabled,
        // The search before stays on screen while the next is asked, as words are typed, but never across a sandbox or a
        // project switch: its hits are paths of a tree no longer beside it, and a press on one opened it there.
        placeholderData: keepWithinSandbox(key, dirOf),
    });

    const pages = computed<readonly WorkspaceSearchResult[]>(() => (enabled.value ? (query.data.value?.pages ?? []) : []));
    // Every page carries the same counts, they describe the whole match set, not the slice that came back.
    const head = computed(() => pages.value[0]);
    // What the search on screen has found so far, while its page is still on the way: it stands in for the answer
    // before it (kept on screen meanwhile), which no longer describes what was typed.
    const live = computed(() => (enabled.value ? foundFor(input.value) : undefined));

    return {
        // Daemon ranks best-first; `text` results are then sorted by path instead, since every hit matches the pattern
        // equally and path order groups a directory's files like an editor's tree.
        groups: computed(() => {
            const groups = live.value ?? pages.value.flatMap((page) => page.groups);
            return scope === `text` ? groups.toSorted((a, b) => (a.path < b.path ? -1 : 1)) : groups;
        }),
        total: computed(() => (live.value === undefined ? (head.value?.total ?? 0) : hitsOf(live.value))),
        files: computed(() => (live.value === undefined ? (head.value?.files ?? 0) : live.value.length)),
        // `total` is a floor: some file had more matches than the engine keeps per file. While files are still arriving
        // every count is one, which the spinner beside it already says.
        partial: computed(() => (live.value === undefined ? (head.value?.partial ?? false) : false)),
        // More pages exist behind the cursor, the panel offers them rather than implying this is everything.
        truncated: computed(() => live.value === undefined && query.hasNextPage.value),
        loadMore: () => void query.fetchNextPage(),
        loadingMore: computed(() => query.isFetchingNextPage.value),
        // Header spinner is about the search itself; a page append has its own loading control.
        searching: computed(() => enabled.value && query.isFetching.value && !query.isFetchingNextPage.value),
        error: computed(() => (enabled.value && query.error.value ? query.error.value.message : undefined)),
        // What the engine did unasked (e.g. a regex rerun literally). Search always reads the shared /work tree, not an
        // agent's own copy or a branch; the note says so when they differ.
        note: computed(() => {
            const said = live.value === undefined ? head.value?.note : undefined;
            return isShared(workspaceView.value) ? said : [said, t(`workspace.useWorkspaceSearch.sharedOnly`)].filter(Boolean).join(` `);
        }),
        // True while input hasn't produced a searchable query yet, in either field: too short or still debouncing.
        pending: computed(
            () => filter.value.trim().length >= 2 && (debounced.value !== filter.value.trim() || debouncedInclude.value !== include.value.trim()),
        ),
    };
}
