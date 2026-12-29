<!-- The workspace's folders as a tree to pick from: a press on a name picks it, one on its arrow opens it. The slot stands
     above them, for an answer that is no folder. -->
<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { Await, ui, vAction } from "@intentic/ui";
import { computed, ref, shallowRef } from "vue";
import { sharedWorkspaceTreeKey } from "../../models/workspace/tree/workspaceTreeKey";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useT } from "@intentic/ui/i18n";

// Directories only; ignored ones (node_modules, .git, gitignored) are excluded. Keeps its own expansion state, separate
// from the explorer's.

const t = useT();

const { picked, excludes, passing } = defineProps<{
    /** The folders drawn as picked. */
    picked: readonly string[];
    // Folders the caller's own schema would refuse, hidden rather than offered: a pick that can only end in a refusal is a
    // dead end with a tree in it.
    excludes?: ((path: string) => boolean) | undefined;
    /** Folders drawn only as the way to one that can be picked: a press opens them. */
    passing?: ((path: string) => boolean) | undefined;
}>();
const emit = defineEmits<{ pick: [path: string] }>();

// Shared workspace tree, under the explorer's own entry so opening this after the tree has drawn costs nothing. Not scoped
// via scopeQuery: folders are workspace-relative regardless of which checkout is active.
const { query, loaded } = useSandboxQuery({
    queryKey: sharedWorkspaceTreeKey(),
    queryFn: () => sandboxRpc.workspace.tree({}),
});

// Only directories, and only non-ignored ones (node_modules, .git, gitignored), minus whatever the caller refuses.
const foldersIn = (entries: readonly WorkspaceTreeEntry[]): readonly WorkspaceTreeEntry[] =>
    entries.filter((entry) => entry.type === `dir` && entry.ignored !== true && excludes?.(entry.path) !== true);

const roots = computed(() => foldersIn(query.data.value?.tree ?? []));

// Children for dirs past the daemon's breadth-first budget. `shallowRef`: the map is replaced wholesale, never
// mutated in place.
const lazy = shallowRef(new Map<string, readonly WorkspaceTreeEntry[]>());
const loading = ref(new Set<string>());
const opened = ref(new Set<string>());

const childrenOf = (entry: WorkspaceTreeEntry): readonly WorkspaceTreeEntry[] | undefined => {
    const listed = entry.children ?? lazy.value.get(entry.path);
    return listed === undefined ? undefined : foldersIn(listed);
};

const load = async (path: string): Promise<void> => {
    if (lazy.value.has(path) || loading.value.has(path)) {
        return;
    }
    loading.value = new Set(loading.value).add(path);
    try {
        const { entries } = await sandboxRpc.workspace.children({ path });
        lazy.value = new Map(lazy.value).set(path, entries);
    } catch {
        // A folder that won't list isn't worth a banner here: it simply stops offering to expand.
        lazy.value = new Map(lazy.value).set(path, []);
    } finally {
        const next = new Set(loading.value);
        next.delete(path);
        loading.value = next;
    }
};

const expand = async (entry: WorkspaceTreeEntry): Promise<void> => {
    const next = new Set(opened.value);
    if (next.has(entry.path)) {
        next.delete(entry.path);
        opened.value = next;
        return;
    }
    next.add(entry.path);
    opened.value = next;
    if (entry.children === undefined) {
        await load(entry.path);
    }
};

// Visible rows flattened with depth, rather than a self-recursing component: one list for keyboard and scroll,
// and depth becomes an indent.
interface FolderRow {
    readonly entry: WorkspaceTreeEntry;
    readonly depth: number;
}
const rows = computed<readonly FolderRow[]>(() => {
    const out: FolderRow[] = [];
    const walk = (entries: readonly WorkspaceTreeEntry[], depth: number): void => {
        for (const entry of entries) {
            out.push({ entry, depth });
            if (opened.value.has(entry.path)) {
                walk(childrenOf(entry) ?? [], depth + 1);
            }
        }
    };
    walk(roots.value, 0);
    return out;
});

// Undefined children means not loaded yet; treated as openable until proven empty.
const openable = (entry: WorkspaceTreeEntry): boolean => {
    const listed = childrenOf(entry);
    return listed === undefined || listed.length > 0;
};

const isPicked = (path: string): boolean => picked.includes(path);
</script>

<template>
    <!-- One name for the whole tree, whichever folders were open: the last listing seen is the likeliest next one. -->
    <Await :of="loaded" imprint="sandbox.folder-picker" :label="t(`sandbox.folderPicker.readingWorkspace`)">
        <!-- Until it has been seen once: the top level's folders as the tree draws them, an expander's square, then a
             folder glyph and a name. -->
        <template #fallback>
            <div role="status" aria-busy="true" class="flex flex-col">
                <span class="sr-only">{{ t(`sandbox.folderPicker.readingWorkspace`) }}</span>
                <div v-for="width in [`w-24`, `w-16`, `w-28`, `w-20`, `w-14`]" :key="width" class="flex items-center" aria-hidden="true">
                    <span class="flex size-6 shrink-0 items-center justify-center"><span class="skeleton block size-2.5" /></span>
                    <span class="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-xs">
                        <span class="skeleton block size-3 shrink-0" />
                        <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5" :class="width" /></span>
                    </span>
                </div>
            </div>
        </template>
        <slot />
        <div v-if="rows.length === 0" :class="ui.emptyState('py-4 text-xs')">
            {{ t(`sandbox.folderPicker.noFoldersInWorkspace`) }}
        </div>
        <div v-else class="flex max-h-72 flex-col overflow-y-auto">
            <div v-for="row in rows" :key="row.entry.path" class="flex items-center" :style="{ paddingLeft: `${row.depth * 0.75}rem` }">
                <!-- Opening and choosing are different intents, so different targets; a leaf keeps the same indent from a spacer so names stay in one column. -->
                <button
                    v-if="openable(row.entry)"
                    type="button"
                    :class="ui.iconButton({ size: `sm` })"
                    :aria-expanded="opened.has(row.entry.path)"
                    :aria-label="opened.has(row.entry.path) ? t(`sandbox.folderPicker.collapse`, { path: row.entry.path }) : t(`sandbox.folderPicker.expand`, { path: row.entry.path })"
                    v-action="() => expand(row.entry)"
                >
                    <Icon
                        :name="loading.has(row.entry.path) ? `spinner` : opened.has(row.entry.path) ? `chevron-down` : `chevron-right`"
                        :spin="loading.has(row.entry.path)"
                        class="text-2xs"
                    />
                </button>
                <span v-else class="h-6 w-6 shrink-0" />

                <button
                    type="button"
                    :aria-pressed="passing?.(row.entry.path) ? undefined : isPicked(row.entry.path)"
                    class="ui-row-select flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:text-content"
                    :class="[passing?.(row.entry.path) ? `text-subtle` : `text-muted`, { 'ui-row-select-on': isPicked(row.entry.path) }]"
                    v-action="() => (passing?.(row.entry.path) ? expand(row.entry) : emit(`pick`, row.entry.path))"
                >
                    <Icon :name="opened.has(row.entry.path) ? `folder-open` : `folder`" class="shrink-0 text-2xs" data-select-glyph />
                    <span class="truncate" data-select-title>{{ row.entry.name }}</span>
                    <Icon v-if="isPicked(row.entry.path)" name="check" class="ml-auto shrink-0 text-2xs text-link" />
                </button>
            </div>
        </div>
    </Await>
</template>
