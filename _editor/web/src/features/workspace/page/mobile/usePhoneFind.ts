import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { basename, parentDir } from "@intentic/ui/path";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { withinScope } from "../../../../app/projectScope";
import { recentFiles } from "../../../../models/workspace/search/recentFilesStore";
import { useFuzzyFiles } from "../../../../models/workspace/search/useFuzzyFiles";
import type { ExplorerSearch } from "../../search/useExplorerSearch";

// FINDING A FILE ON A PHONE, which has neither the desktop's tree to look down nor its Ctrl+P. Pressing the field opens
// the search: the files opened last while nothing is typed, then every file in the workspace whose name matches, this
// folder's own first. Its open state is in the address (`?find=`), so the phone's back leaves the search before it leaves
// the folder, and a file opened from the list comes back to it with its words as they were.

/** One row of the answer: the entry, and the folder it is in where that is not the one on screen. */
export interface FoundEntry {
    readonly node: WorkspaceTreeEntry;
    readonly where: string | undefined;
}

const FIND_QUERY = `find`;
const RECENT_SHOWN = 20;

/** A folder as a row has room for it: its last two names, since a path's start is what the most rows share. */
export const nearFolder = (dir: string): string => {
    const names = dir.split(`/`);
    return names.length <= 2 ? dir : `…/${names.slice(-2).join(`/`)}`;
};

/**
 * This folder's matches in its own order, then the workspace's by rank, each file once. The rank reads whole paths and lifts
 * what was opened lately, so a file whose own name holds what was typed goes before one that only sits in such a folder.
 */
export const foundEntries = (
    query: string,
    listing: readonly WorkspaceTreeEntry[],
    ranked: readonly string[],
    entryAt: (path: string) => WorkspaceTreeEntry | undefined,
): readonly FoundEntry[] => {
    const words = query.trim().toLowerCase();
    const named = (path: string): boolean => basename(path).toLowerCase().includes(words);
    const here = listing.filter((node) => named(node.path));
    const shown = new Set(here.map((node) => node.path));
    const rest = ranked.filter((path) => !shown.has(path));
    return [
        ...here.map((node) => ({ node, where: undefined })),
        ...[...rest.filter(named), ...rest.filter((path) => !named(path))].map((path) => foundAt(path, entryAt)),
    ];
};

const foundAt = (path: string, entryAt: (path: string) => WorkspaceTreeEntry | undefined): FoundEntry => {
    const dir = parentDir(path);
    return { node: entryAt(path) ?? { name: basename(path), path, type: `file` }, where: dir === `` ? undefined : nearFolder(dir) };
};

export const usePhoneFind = (options: {
    readonly search: Pick<ExplorerSearch, `filter` | `scope` | `contentMode` | `clear`>;
    /** The open folder's entries, as its list shows them. */
    readonly listing: () => readonly WorkspaceTreeEntry[];
    readonly entryAt: (path: string) => WorkspaceTreeEntry | undefined;
    /** A folder's own entries, undefined while it is unlisted. */
    readonly listingOf: (dir: string) => readonly WorkspaceTreeEntry[] | undefined;
}) => {
    const route = useRoute();
    const router = useRouter();
    const { filter, scope, contentMode, clear } = options.search;

    const finding = computed(() => route.query[FIND_QUERY] !== undefined);
    const start = (): void => {
        if (!finding.value) {
            left = undefined;
            void router.push({ query: { ...route.query, [FIND_QUERY]: `1` } });
        }
    };
    // Back where it was opened from, when that is what lies behind it; an address that opened on the search has nothing
    // there of this page's, and just drops the word.
    const leave = (): void => {
        const { [FIND_QUERY]: _find, ...rest } = route.query;
        const bare = router.resolve({ path: route.path, query: rest }).fullPath;
        if (router.options.history.state[`back`] === bare) {
            router.back();
            return;
        }
        void router.replace({ query: rest });
    };

    // A search left by opening a folder it found is taken up again by back, as it was; one opened anew starts empty.
    let left: { readonly text: string; readonly scope: `name` | `text` } | undefined;
    watch(finding, (on) => {
        if (on) {
            if (left !== undefined) {
                filter.value = left.text;
                scope.value = left.scope;
            }
            return;
        }
        left = { text: filter.value, scope: scope.value };
        clear();
    });

    const naming = computed(() => finding.value && !contentMode.value);
    const names = useFuzzyFiles(filter, naming);
    const typed = computed(() => filter.value.trim() !== ``);

    // A file whose folder is listed and no longer holds it has gone; one in a folder not listed yet may well be there.
    const recent = computed<readonly FoundEntry[]>(() =>
        !naming.value
            ? []
            : recentFiles()
                  .filter((path) => withinScope(path) && (options.entryAt(path) !== undefined || options.listingOf(parentDir(path)) === undefined))
                  .slice(0, RECENT_SHOWN)
                  .map((path) => foundAt(path, options.entryAt)),
    );
    const matches = computed<readonly FoundEntry[]>(() =>
        naming.value && typed.value ? foundEntries(filter.value, options.listing(), names.paths.value, options.entryAt) : [],
    );

    return {
        finding,
        typed,
        start,
        leave,
        rows: computed(() => (typed.value ? matches.value : recent.value)),
        busy: computed(() => naming.value && typed.value && (names.searching.value || names.pending.value)),
        error: computed(() => (naming.value ? names.error.value : undefined)),
    };
};
