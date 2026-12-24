<!-- What the card's last turn asked as it closed, in its own words (AgentCard): the reader decides from the board whether it
     is worth opening now, where "Left open" and a count said only that there was something to read. The first of them, the
     rest counted, every one in the hover. The glyph stays quiet: the card's press wears the tone. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { computed } from "vue";

const props = defineProps<{ items: readonly LeftOpenItem[]; dense?: boolean }>();

const more = computed(() => props.items.length - 1);
const every = computed(() => props.items.map((item) => (more.value === 0 ? item.text : `• ${item.text}`)).join(`\n`));
</script>

<template>
    <p v-tooltip.top.lines="every" class="flex min-w-0 max-w-full items-start gap-1.5 text-2xs leading-4 text-content" :class="dense ? 'w-full' : ''" data-closing-ask>
        <span class="flex h-4 shrink-0 items-center" aria-hidden="true"><Icon name="comments" class="text-2xs text-subtle" /></span>
        <span class="line-clamp-2 min-w-0 flex-1">{{ items[0]?.text }}</span>
        <span v-if="more > 0" class="shrink-0 text-subtle tabular-nums">+{{ more }}</span>
    </p>
</template>
