<!-- A file or folder in the phone's Files: pressed to open, its ⋯ (or a long press) for what else can be done with it. -->
<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { explorerColorClass, formatAge, iconForEntry, StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { specialChip } from "../../explorer/specialPaths";
import { deadLink } from "../../explorer/tree/treeRows";

const { node, where, arriving } = defineProps<{
    node: WorkspaceTreeEntry;
    /** The folder it is in, for a row met outside it: a file found by name, or opened recently. */
    where?: string | undefined;
    /** Not on disk under this name yet: still being sent, or its upload failed. Such a row offers nothing. */
    arriving?: `coming` | `failed` | undefined;
}>();

const emit = defineEmits<{ open: []; more: [from: HTMLElement] }>();

const t = useT();
const words = useVocabulary();

const locked = computed(() => isLockedWorkspacePath(node.path));
const quiet = computed(() => node.ignored === true || locked.value || deadLink(node) || arriving !== undefined);
// The desktop tree's colour for its kind, which is what tells rows apart at a glance.
const ink = computed(() => (quiet.value ? `text-subtle` : explorerColorClass(node.name, node.type, false)));
const chip = computed(() => specialChip(node.path, words.value));

const onLongPress = (event: PointerEvent): void => {
    const from = event.currentTarget ?? event.target;
    if (arriving === undefined && from instanceof HTMLElement) {
        emit(`more`, from);
    }
};
const onMore = (event: MouseEvent): void => {
    if (event.currentTarget instanceof HTMLElement) {
        emit(`more`, event.currentTarget);
    }
};
</script>

<template>
    <div class="flex items-center pr-1.5">
        <button
            type="button"
            class="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5 pl-3 pr-1 text-left transition-colors active:bg-overlay"
            v-longpress="onLongPress"
            @click="emit(`open`)"
        >
            <!-- Private rows are dimmed and open their explanatory tab. -->
            <Icon :name="locked ? `lock` : iconForEntry(node.name, node.type)" class="shrink-0 text-base" :class="ink" />
            <span class="min-w-0 flex-1">
                <span class="block truncate text-sm" :class="quiet && `text-subtle`">{{ node.name }}</span>
                <span v-if="where" class="block truncate text-2xs text-subtle">{{ where }}</span>
            </span>
            <Icon v-if="arriving === `failed`" name="exclamation-triangle" aria-hidden="true" class="shrink-0 text-xs text-danger" />
            <Icon v-else-if="arriving === `coming`" name="spinner" :spin="true" aria-hidden="true" class="shrink-0 text-xs text-subtle" />
            <!-- A symlink wears its target's icon; this marker shows it's a pointer. No hover, so the sheet says where. -->
            <Icon
                v-if="node.link !== undefined"
                :name="node.link.state === undefined ? `link` : `link-broken`"
                class="shrink-0 text-xs"
                :class="node.link.state === undefined ? `text-subtle` : `text-warning`"
            />
            <!-- What the sandbox does with this entry (specialPaths.ts). No hover on touch, so the chip alone names it. -->
            <StatusBadge v-if="chip" :variant="chip.tone" :icon="chip.icon" :label="chip.label" size="xs" class="shrink-0" />
            <span v-if="node.type === `file` && node.mtime !== undefined" class="shrink-0 text-2xs tabular-nums text-subtle">{{
                formatAge(node.mtime)
            }}</span>
        </button>
        <button
            v-if="arriving === undefined"
            type="button"
            :class="ui.iconButton({ size: `xl`, tone: `subtle` })"
            :aria-label="t(`chat.chatTurnDeliverables.moreFor`, { name: node.name })"
            aria-haspopup="menu"
            @click="onMore"
        >
            <Icon name="ellipsis" class="text-base" />
        </button>
    </div>
</template>
