<!-- How many a dock line stands for ("1/5", "+2"), and the press that opens all of them over the chat. -->
<script setup lang="ts">
import { ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";

// OVER THE CHAT, NOT IN IT: the list used to unfold in the dock and pushed the transcript out by its own height. A panel
// takes nothing from the page and closes on the next press beside it.

/** `count`: where the line is among them if it goes through them ("1/5"), else how many more there are ("+2"). */
defineProps<{ count: string; header: string }>();

const t = useT();
/** Its caller may open it from elsewhere on the line. */
const open = defineModel<boolean>({ default: false });
const anchor = ref<HTMLElement>();
</script>

<template>
    <button
        ref="anchor"
        type="button"
        :class="ui.textButton({ tone: `quiet`, size: `xs` }, `px-1.5`)"
        :aria-expanded="open"
        :aria-label="`${t(`chat.dock.all`)} · ${count}`"
        v-tooltip.top="t(`chat.dock.all`)"
        data-dock-list
        @click="open = !open"
    >
        <span class="tabular-nums">{{ count }}</span>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="anchor" cross="end" :header="header" titled padded panel-class="w-[26rem] max-w-[calc(100vw-1rem)]">
        <!-- Its own container, so the rows in it measure the panel rather than the pane under it. -->
        <div class="@container flex min-h-0 flex-col text-2xs"><slot :close="() => (open = false)" /></div>
    </ResponsiveOverlay>
</template>
