<script setup lang="ts">
import { type IconName, ui } from "@intentic/ui";
import { ref } from "vue";

// The lane past the reading column, and the one mark standing in it: an errand's own words. A glyph is the whole of the
// mark, its name on hover, its material opening under the bar, so nothing an agent was GIVEN takes width away from the
// conversation. What it THOUGHT and RAN is not here: that stands on the spine down the column's other edge
// (ChatTurnAsides).

defineProps<{
    icon: IconName;
    // What the mark stands for: the lane has no room to write it.
    label: string;
    tip: string;
}>();

const open = ref(false);
// Opened by find-in-page: shown at once, since the browser scrolls to the match before a fold would finish.
const found = ref(false);
const toggle = (): void => {
    found.value = false;
    open.value = !open.value;
};
const onFound = (): void => {
    found.value = true;
    open.value = true;
};
</script>

<template>
    <!-- `chat-mark-open` is what makes the bar stick to its own material: the chip that opened a long run has to stay
         pressable at the end of it (chat.css). -->
    <div class="flex w-full flex-col" :class="open && `chat-mark-open`">
        <!-- The mark is out of flow past the column once there is margin to hold it; beside the line said here before that. -->
        <div class="chat-mark-bar relative flex w-full items-center justify-end gap-2">
            <slot />
            <div class="chat-mark-lane flex shrink-0 items-center gap-1">
                <button type="button" :class="ui.chip({ on: open }, `shrink-0`)" :aria-expanded="open" :aria-label="label" v-tooltip.left="tip" @click="toggle">
                    <Icon :name="icon" class="text-2xs" />
                </button>
            </div>
        </div>
        <!-- One node open or shut, in the page while shut so find-in-page reaches it: beforematch reveals the element it fired
             on, and a swapped-in copy would lose the match. It is its own capped scroll box, so what the slot draws must not
             scroll (`.chat-mark-material` in chat.css). -->
        <div
            :tabindex="open ? 0 : undefined"
            role="region"
            :aria-label="label"
            class="chat-mark-material max-h-64 overflow-auto rounded-lg"
            :class="found && `chat-mark-found`"
            :hidden.attr="open ? undefined : `until-found`"
            @beforematch="onFound"
        >
            <slot name="material" />
        </div>
    </div>
</template>
