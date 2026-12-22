<script setup lang="ts">
import type { ActionItem } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// WHAT CAN BE DONE WITH ONE MESSAGE, floated over its top edge while the pointer is on it or a key brought the focus in,
// as a board card's presses are (CardHoverBar): it takes no room at rest and moves nothing as it comes. It stays at the
// top of what is in sight of a message taller than the pane, and steps aside for a page opened in it, which has buttons
// of its own along the same edge. A phone has no pointer: a long press on the message opens the same list as a sheet
// (ChatMessage), and these stay there for a screen reader.

defineProps<{
    actions: readonly ActionItem[];
    /** Kept up while something opened from it is open, so that is seen to belong to it. */
    held: boolean;
}>();

const t = useT();
</script>

<template>
    <div class="pointer-events-none absolute -top-7 right-0 bottom-0 z-10 select-none">
        <div
            role="toolbar"
            :aria-label="t(`ui.action.moreActions`)"
            data-message-bar
            class="sticky top-1 flex items-center gap-0.5 rounded-lg border border-line bg-card/80 p-0.5 shadow-md backdrop-blur-xl backdrop-saturate-150 transition-opacity"
            :class="held ? `pointer-events-auto` : `pointer-events-none opacity-0 group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-has-[[data-message-page]:hover]/message:pointer-events-none group-has-[[data-message-page]:hover]/message:opacity-0 focus-within:pointer-events-auto focus-within:opacity-100`"
        >
            <button
                v-for="action in actions"
                :key="action.id"
                type="button"
                class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-content/10 hover:text-content"
                :aria-label="action.label"
                :data-act="action.id"
                v-tooltip.top="action.label"
                @click="action.run($event.currentTarget as HTMLElement)"
            >
                <Icon :name="action.icon" class="text-sm" />
            </button>
        </div>
    </div>
</template>
