<script setup lang="ts">
import type { WorkspaceSearchGroup, WorkspaceSearchHit } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { formatCount, iconForEntry, Notice, uniformRows, useDevice, useRowWindow } from "@intentic/ui";
import { codeLangForPath } from "@intentic/code-read";
import { type SnippetPiece, snippetPieces, snippetTokens, snippetWindow } from "./searchSnippet";
import { warmFileWindow } from "../../../models/workspace/files/fileWindow";
import type { LineMatch, OpenMode } from "../../../models/workspace/tabs/workspaceTabs";
import { basename, parentDir } from "@intentic/ui/path";
import { useT } from "@intentic/ui/i18n";

// Workspace search results for the explorer sidebar: file header rows plus indented match rows, styled and
// keyboard-navigable like WorkspaceTree but flat. Virtualization is load-bearing: colouring every row overflows the
// highlighter's LRU and the re-render loop never converges, so only the visible window is painted. A row's colour
// comes from the file's own grammar (codeLangForPath); marked spans are pieces from searchSnippet.ts, not v-html.

const t = useT();

const { groups, total, files, partial, truncated, searching, pending, loadingMore, error, note, query } = defineProps<{
    groups: readonly WorkspaceSearchGroup[];
    // Total across the whole match set, not just what's rendered below.
    total: number;
    files: number;
    // Whether `total` is a floor: some file had more matches than the engine keeps per file.
    partial: boolean;
    truncated: boolean;
    searching: boolean;
    pending: boolean;
    loadingMore: boolean;
    error?: string;
    // What the engine did that the query didn't ask for, such as rerunning an unparseable regex as literal text.
    note?: string;
    query: string;
}>();
// Mode follows the gesture: click previews, double-click keeps the tab.
const emit = defineEmits<{ openMatch: [path: string, line: number, mode: OpenMode, match: LineMatch]; loadMore: [] }>();

// A line of the list: as tall as a code editor's under a pointer, tall enough to be pressed under a thumb.
const { mobile } = useDevice();
const rowHeight = computed(() => (mobile.value ? 40 : 22));
// How far the Load-more control extends the scroll surface past the last row.
const footerHeight = computed(() => (mobile.value ? 48 : 32));

type ResultRow =
    | { key: string; index: number; kind: "file"; group: WorkspaceSearchGroup }
    | { key: string; index: number; kind: "match"; path: string; lang: string | undefined; hit: WorkspaceSearchHit };

// Row descriptors only, cheap to rebuild at any result-set size; nothing here touches the highlighter.
const rows = computed<ResultRow[]>(() => {
    const list: ResultRow[] = [];
    for (const group of groups) {
        // One resolution per file, not per hit: every hit in a group is a line of the same file.
        const lang = codeLangForPath(group.path);
        list.push({ key: group.path, index: list.length, kind: `file`, group });
        for (const hit of group.hits) {
            list.push({ key: `${group.path}:${hit.line}`, index: list.length, kind: `match`, path: group.path, lang, hit });
        }
    }
    return list;
});

// Roving tabindex over all rows, headers included; the window keeps the focused row rendered even off-screen.
const lead = ref<string | null>(null);
const rowEls = new Map<string, HTMLElement>();
const keys = computed(() => rows.value.map((row) => row.key));
const leadIndex = computed(() => (lead.value === null ? -1 : keys.value.indexOf(lead.value)));
const tabbableKey = computed<string | null>(() => (leadIndex.value !== -1 ? lead.value : (keys.value[0] ?? null)));

// ---- the window ----
const scroller = ref<HTMLElement>();
const { first, last, total: rowsHeight, onScroll, show, toTop } = useRowWindow(scroller, () => uniformRows(rows.value.length, rowHeight.value));

// The phone's page takes its reader back to where these were left (page/mobile/useKeptPlace.ts).
defineExpose({ scroller });

interface PaintedRow {
    readonly row: ResultRow;
    readonly elided: boolean;
    readonly pieces: readonly SnippetPiece[];
}

const paint = (row: ResultRow): PaintedRow => {
    if (row.kind === `file`) {
        return { row, elided: false, pieces: [] };
    }
    const snippet = snippetWindow(row.hit);
    return { row, elided: snippet.elided, pieces: snippetPieces(snippet, snippetTokens(snippet.text, row.lang)) };
};

// Rows actually rendered, and the only ones ever coloured; the focused row stays in even when off-screen.
const visible = computed<PaintedRow[]>(() => {
    const painted = rows.value.slice(first.value, last.value).map(paint);
    const focused = leadIndex.value;
    if (focused !== -1 && (focused < first.value || focused >= last.value)) {
        painted.push(paint(rows.value[focused]!));
    }
    return painted;
});

// A new query is a new list: keep the scroll position for an appended page, drop it for a different search.
watch(() => query, toTop);

// `total` and `files` count matching lines, not occurrences, the engine's own unit; the trailing `+` flags a floor,
// either the per-file cap or the scan's row ceiling on broad queries.
const shown = computed(() => groups.reduce((sum, group) => sum + group.hits.length, 0));
const summary = computed(() => {
    // The `+` sits on the number, not the noun (`4,211+ matches`, not `4,211 matches+`).
    const floor = partial ? `+` : ``;
    // A floor is never one: `1+ matches` takes the plural (5 picks it in every language, Polish "many" included).
    const matches = t(`workspace.workspaceSearchResults.matchCount`, { count: `${formatCount(total)}${floor}` }, partial ? 5 : total);
    const scope = t(`workspace.workspaceSearchResults.matchesInFiles`, { matches, count: `${formatCount(files)}${floor}` }, partial ? 5 : files);
    return truncated ? t(`workspace.workspaceSearchResults.showing`, { scope, shown: formatCount(shown.value) }) : scope;
});

const activate = (row: ResultRow, mode: OpenMode): void => {
    if (row.kind === `file`) {
        const [hit] = row.group.hits;
        if (hit !== undefined) {
            emit(`openMatch`, row.group.path, hit.line, mode, hit);
        }
        return;
    }
    emit(`openMatch`, row.path, row.hit.line, mode, row.hit);
};

// ---- the read ahead ----
// The pointer resting on a row, or the keyboard, says which file is probably next: its read starts then, so the press
// finds it here or nearly. A pointer passing down the list rests on nothing, and a press waits for no rest.
const REST_MS = 60;
let resting: ReturnType<typeof setTimeout> | undefined;
const passOn = (): void => clearTimeout(resting);
const restOn = (row: ResultRow, event?: PointerEvent): void => {
    passOn();
    const path = row.kind === `file` ? row.group.path : row.path;
    if (event?.type === `pointerdown`) {
        warmFileWindow(path);
        return;
    }
    resting = setTimeout(() => warmFileWindow(path), REST_MS);
};
onBeforeUnmount(passOn);

// ---- focus ----
const setRowEl = (key: string, el: unknown): void => {
    if (el) {
        rowEls.set(key, el as HTMLElement);
    } else {
        rowEls.delete(key);
    }
};
// Scrolls before focusing: the target row may not be mounted in a virtualized list yet, so focus() would no-op.
const focusIndex = async (index: number): Promise<void> => {
    const row = rows.value[index];
    if (row === undefined) {
        return;
    }
    lead.value = row.key;
    restOn(row);
    await show(index);
    rowEls.get(row.key)?.focus();
};
const onKeydown = (event: KeyboardEvent): void => {
    const count = rows.value.length;
    if (count === 0) {
        return;
    }
    if (event.key === `ArrowDown` || event.key === `ArrowUp`) {
        const at = leadIndex.value;
        void focusIndex(Math.min(count - 1, Math.max(0, at + (event.key === `ArrowDown` ? 1 : -1))));
        event.preventDefault();
    } else if (event.key === `Home` || event.key === `End`) {
        void focusIndex(event.key === `Home` ? 0 : count - 1);
        event.preventDefault();
    }
};
</script>

<template>
    <div class="flex h-full min-h-0 flex-col">
        <!-- Pinned above the list: the match count is the one number a searcher comes back to check. -->
        <p v-if="rows.length > 0" class="shrink-0 px-2 pt-1 pb-1 text-2xs text-subtle">{{ summary }}</p>
        <Notice v-if="note" tone="warning" size="xs" class="mx-1.5 mb-1 shrink-0">{{ note }}</Notice>
        <!-- In the list's place, under the field: at the foot of the pane, where they stood, nobody looked for them, and on a
             phone they were behind the keyboard. -->
        <p v-if="error" class="shrink-0 px-3 py-3 text-center text-2xs text-danger">{{ error }}</p>
        <p v-else-if="query.trim().length < 2" class="shrink-0 px-3 py-3 text-center text-2xs text-subtle max-md:py-8 max-md:text-xs">
            {{ t(`workspace.workspaceSearchResults.typeAtLeast2`) }}
        </p>
        <p
            v-else-if="rows.length === 0 && (searching || pending)"
            class="shrink-0 px-3 py-3 text-center text-2xs text-subtle max-md:py-8 max-md:text-xs"
        >
            <Icon name="spinner" spin />
        </p>
        <p v-else-if="rows.length === 0" class="shrink-0 px-3 py-3 text-center text-2xs text-subtle max-md:py-8 max-md:text-xs">
            {{ t(`workspace.workspaceSearchResults.noMatchesInFile`) }}
        </p>
        <div
            ref="scroller"
            class="min-h-0 flex-1 overflow-auto"
            role="listbox"
            :aria-label="t(`workspace.workspaceSearchResults.searchResults`)"
            @scroll.passive="onScroll"
            @keydown="onKeydown"
        >
            <!-- Full-list height keeps the scrollbar honest; only on-screen rows render, each at its own index. -->
            <div class="relative" :style="{ height: `${rowsHeight + (truncated ? footerHeight : 0)}px` }">
                <template v-for="painted in visible" :key="painted.row.key">
                    <button
                        v-if="painted.row.kind === 'file'"
                        :ref="(el) => setRowEl(painted.row.key, el)"
                        type="button"
                        role="option"
                        :tabindex="tabbableKey === painted.row.key ? 0 : -1"
                        class="ui-row-select absolute inset-x-0 flex items-center gap-1.5 px-2 text-left text-[0.8125rem]"
                        :style="{ top: `${painted.row.index * rowHeight}px`, height: `${rowHeight}px` }"
                        @click="activate(painted.row, 'preview')"
                        @dblclick="activate(painted.row, 'keep')"
                        @focus="lead = painted.row.key"
                        @pointerenter="restOn(painted.row, $event)"
                        @pointerdown="restOn(painted.row, $event)"
                        @pointerleave="passOn"
                    >
                        <Icon :name="iconForEntry(basename(painted.row.group.path), 'file', false)" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 truncate text-content/90">{{ basename(painted.row.group.path) }}</span>
                        <span class="min-w-0 flex-1 truncate text-2xs text-subtle">{{ parentDir(painted.row.group.path) }}</span>
                        <!-- `+` marks a file where the engine stopped counting its matches, same as the summary's `+`. A count,
                             not a tag: the number alone, in the type of the folder beside it. -->
                        <span class="shrink-0 text-2xs tabular-nums text-muted"
                            >{{ painted.row.group.hits.length }}{{ painted.row.group.capped ? `+` : `` }}</span
                        >
                    </button>
                    <button
                        v-else
                        :ref="(el) => setRowEl(painted.row.key, el)"
                        type="button"
                        role="option"
                        :tabindex="tabbableKey === painted.row.key ? 0 : -1"
                        class="ui-row-select absolute inset-x-0 flex items-center gap-2 pr-2 pl-6 text-left"
                        :style="{ top: `${painted.row.index * rowHeight}px`, height: `${rowHeight}px` }"
                        @click="activate(painted.row, 'preview')"
                        @dblclick="activate(painted.row, 'keep')"
                        @focus="lead = painted.row.key"
                        @pointerenter="restOn(painted.row, $event)"
                        @pointerdown="restOn(painted.row, $event)"
                        @pointerleave="passOn"
                    >
                        <span class="w-7 shrink-0 text-right font-mono text-2xs text-subtle">{{ painted.row.hit.line }}</span>
                        <!-- One span per colour token; the matched run is a `<mark>` (see searchSnippet.ts). -->
                        <span class="min-w-0 flex-1 truncate font-mono text-xs text-content/90"
                            ><span v-if="painted.elided" class="text-subtle">…</span
                            ><template v-for="(piece, index) in painted.pieces" :key="index"
                                ><mark v-if="piece.hit" :style="piece.style">{{ piece.text }}</mark
                                ><span v-else :style="piece.style">{{ piece.text }}</span></template
                            ></span
                        >
                    </button>
                </template>
                <!-- Each page is a fresh workspace search, not a slice already held in memory. -->
                <button
                    v-if="truncated"
                    type="button"
                    class="ui-row-select absolute inset-x-0 flex items-center justify-center gap-1.5 text-2xs text-link"
                    :style="{ top: `${rowsHeight}px`, height: `${footerHeight}px` }"
                    :disabled="loadingMore"
                    @click="emit('loadMore')"
                >
                    <Icon :name="loadingMore ? `spinner` : `chevron-down`" :spin="loadingMore" class="text-[0.6rem]" />
                    {{ loadingMore ? t(`ui.status.loading`) : t(`workspace.workspaceSearchResults.showMoreMatches`) }}
                </button>
            </div>
        </div>
    </div>
</template>

<style scoped>
/* Match keeps its syntax colour; only a tinted background is added, since recolouring would lose that signal. */
mark {
    background: color-mix(in srgb, var(--color-primary-500) 28%, transparent);
    color: inherit;
    border-radius: 2px;
    padding-inline: 1px;
    margin-inline: -1px;
}
</style>
