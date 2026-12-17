<!-- A folder, or a file with nothing inside worth showing (a lockfile, a config, an archive): its glyph and its name on one line, a chip in a grid of chips, with what a reader checks at its end: a folder's tree icons, a file's size and age. -->
<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { explorerColorClass, formatBytes, type IconName, iconForEntry } from "@intentic/ui";
import { computed } from "vue";
import { focusInput } from "@intentic/ui/inline-rename";
import { useT } from "@intentic/ui/i18n";
import { fileAge } from "./homeDates";
import { provisionalAt } from "../../../models/workspace/files/provisionalEntries";
import { provisionalTooltip } from "../explorer/tree/treeRows";
import type { RowAction } from "../explorer/rowActions";

const t = useT();

// The same props and events as a grid tile (HomeTile.vue says what each one means), so the home hands either the same.
const {
    entry,
    selected = false,
    locked = false,
    pending = false,
    dimmed = false,
    tabindex = -1,
    renaming = false,
    dropTarget = false,
    dragging = false,
    dropDir,
    where,
    actions = [],
} = defineProps<{
    entry: WorkspaceTreeEntry;
    where?: string;
    selected?: boolean;
    locked?: boolean;
    pending?: boolean;
    dimmed?: boolean;
    tabindex?: number;
    renaming?: boolean;
    dropTarget?: boolean;
    dragging?: boolean;
    dropDir?: string;
    // What its tree row offers beside its name (rowActions.ts): its checks, its runs, its documents, its panel.
    actions?: readonly RowAction[];
}>();

const draft = defineModel<string>("draft", { default: `` });

const emit = defineEmits<{
    select: [event: MouseEvent];
    open: [];
    enter: [el: HTMLElement];
    leave: [];
    contextmenu: [event: MouseEvent];
    commit: [];
    cancel: [];
    pointerdown: [event: PointerEvent];
    dragover: [event: DragEvent];
    dragleave: [event: DragEvent];
    drop: [event: DragEvent];
}>();

const icon = computed<IconName>(() => (locked ? `lock` : iconForEntry(entry.name, entry.type)));
const color = computed(() => (locked ? `text-subtle` : explorerColorClass(entry.name, entry.type, dimmed)));
const quiet = computed(() => dimmed || locked || pending);
// A chip stands on a faint fill of its own at rest, picked or not, so a strip of them reads as places to go rather than
// loose words. A pick adds no fill (its glyph and name are inked) and takes no hover; a drop's fill is the row's own
// (`ui-row-select-drop`), which a fill set here would paint over.
const resting = computed(() => !dropTarget);
// A file's size and age; the line the home hands (a result's folder, a time under a date heading) stands for the age.
const facts = computed(() => {
    if (entry.type === `dir`) {
        return where;
    }
    const age = where ?? fileAge(entry.mtime);
    return [entry.size === undefined ? undefined : formatBytes(entry.size), age].filter((part) => part !== undefined && part !== ``).join(` · `);
});
// The tree's rule for its row icons: an icon that is evidence (a repository with checks, one that runs) stands, faint;
// one that is only something to do (its panel) shows on hover, on focus, and on the selected chip.
const actionClass = (action: RowAction): string =>
    selected
        ? `opacity-100`
        : action.standing
          ? `opacity-50 group-hover:opacity-100`
          : `pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-visible:opacity-100`;
// Selects the chip as it runs, as the tree selects the row, so the highlight follows what was just opened.
const run = (action: RowAction, event: MouseEvent): void => {
    emit(`select`, event);
    action.run();
};
</script>

<template>
    <!-- A div, as a grid tile's is: the rename field takes keys in Firefox, and no native drag freezes the tab in Brave.
         Picked, its glyph and name are inked (the kit's pick), on the same resting fill as the rest. -->
    <div
        role="option"
        :aria-selected="selected"
        :aria-label="entry.name"
        :data-home-tile="entry.path"
        :data-drop-dir="dropDir"
        :tabindex="tabindex"
        class="ui-row-select ui-row-select-horizontal group flex h-9 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs select-none"
        v-tooltip.bottom="pending ? provisionalTooltip(provisionalAt(entry.path)) : undefined"
        :class="{
            'ui-row-select-on': selected,
            'ui-row-select-drop': dropTarget,
            'bg-content/[0.045]': resting,
            'hover:bg-content/[0.08]': resting && !selected,
            'opacity-60': pending,
            'opacity-40': dragging,
        }"
        @click="emit('select', $event)"
        @dblclick="emit('open')"
        @contextmenu="emit('contextmenu', $event)"
        @pointerdown="emit('pointerdown', $event)"
        @pointerenter="emit('enter', $event.currentTarget as HTMLElement)"
        @pointerleave="emit('leave')"
        @dragstart.prevent
        @dragover="emit('dragover', $event)"
        @dragleave="emit('dragleave', $event)"
        @drop="emit('drop', $event)"
    >
        <Icon
            :name="pending ? 'spinner' : icon"
            :spin="pending"
            :data-select-glyph="pending ? undefined : ''"
            class="shrink-0 text-sm"
            :class="pending ? 'text-subtle' : selected ? '' : color"
            aria-hidden="true"
        />
        <input
            v-if="renaming"
            v-model="draft"
            type="text"
            :aria-label="t(`workspace.homeTile.newName`)"
            class="ui-field-box ui-field-inline h-6 min-w-0 flex-1 px-1 text-xs"
            @click.stop
            @dblclick.stop
            @keydown.stop
            @keydown.enter.prevent="emit('commit')"
            @keydown.esc.prevent="emit('cancel')"
            @blur="emit('commit')"
            @vue:mounted="focusInput"
        />
        <span
            v-else
            data-select-title
            class="min-w-0 flex-1 truncate"
            :class="selected ? '' : quiet ? 'text-subtle' : 'text-content/90'"
            v-tooltip.bottom.overflow="entry.name"
            >{{ entry.name }}</span
        >
        <Icon v-if="entry.link !== undefined" name="link" class="shrink-0 text-[0.65rem] text-subtle" :aria-label="t(`workspace.words.symlink`)" />
        <span v-if="facts" class="max-w-[45%] shrink-0 truncate text-2xs text-subtle tabular-nums" v-tooltip.bottom.overflow="facts">{{ facts }}</span>
        <!-- Its own presses: they neither open the folder nor start a drag from it. -->
        <button
            v-for="action in renaming ? [] : actions"
            :key="action.id"
            type="button"
            class="-mx-0.5 flex size-5 shrink-0 items-center justify-center rounded text-2xs text-subtle transition hover:text-content"
            :class="actionClass(action)"
            :aria-label="action.tooltip"
            v-tooltip.bottom="action.tip ?? action.tooltip"
            @click.stop="run(action, $event)"
            @dblclick.stop
            @pointerdown.stop
        >
            <Icon :name="action.icon" aria-hidden="true" />
        </button>
    </div>
</template>
