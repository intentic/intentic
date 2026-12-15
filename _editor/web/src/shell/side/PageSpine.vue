<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { commandShortcut } from "../../workbench/commands/useCommands";
import RailIcon from "../rail/RailIcon.vue";
import { PAGE_MARK } from "./sideLayout";

// THE PAGE UNDER THE CHAT THAT COVERS IT, as a spine where the page stood between the rail and the chat
// (models/conversations/panel/chatPanelLayout.ts `chatFills`). Its rail tile's glyph and its name running down the spine
// say which page is there, so a page out of sight never reads as a page gone; a press brings it back beside the chat at the
// width the chat had. The panel's edge lies along its left, so a drag from there pulls the page back out as well. The
// whole height is the press, as the folded chat's bookmark is its own (ChatTucked.vue). Presentational: the panel answers.

const emit = defineEmits<{ show: [] }>();

const t = useT();
const page = inject(PAGE_MARK, undefined);
const mark = computed(() => page?.value);
const label = computed(() =>
    mark.value === undefined ? t(`shell.sidePanel.showPageUnnamed`) : t(`shell.sidePanel.showPage`, { page: mark.value.title }),
);
</script>

<template>
    <!-- On the page's own ground, not the chat's, so it reads as the edge of what lies under the chat rather than a margin
         of the chat. `rounded-[inherit]`: the panel lies into the rail's frame with rounded start corners (iconRail.css),
         and the spine keeps to them. -->
    <button
        type="button"
        class="page-spine touch-target flex w-8 shrink-0 flex-col items-center gap-2.5 rounded-[inherit] border-r border-line bg-canvas pt-3 pb-3 text-muted transition-colors hover:bg-overlay hover:text-content motion-reduce:transition-none"
        :aria-label="label"
        v-tooltip.right="{ title: label, note: t(`shell.sidePanel.showPageNote`), keys: commandShortcut(`chat.toggleFills`) }"
        @click="emit('show')"
    >
        <RailIcon
            v-if="mark?.section !== undefined"
            :section="mark.section"
            :fallback="mark.icon"
            :label="mark.title"
            :monogram="mark.monogram"
            class="text-sm"
        />
        <Icon name="chevrons-right" class="text-xs" />
        <span v-if="mark !== undefined" class="min-h-0 truncate text-xs [writing-mode:vertical-rl]">{{ mark.title }}</span>
    </button>
</template>
