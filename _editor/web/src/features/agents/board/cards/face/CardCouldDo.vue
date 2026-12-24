<!-- What its last turn left or offered and nobody waits for: a glyph and a count in the card's corner, the list in its
     hover, as a push it made is (CardPushed). A line of its own read as something to do on a card that asks nothing, and
     forty finished cards each grew by it. A mark, never a press: the chat's own line has Do these (ChatCouldDo). -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const props = defineProps<{ items: readonly LeftOpenItem[] }>();

const t = useT();
const named = computed(() => t(`agents.words.couldDo`, { count: props.items.length }, props.items.length));
const every = computed(() => [named.value, ...props.items.map((item) => `• ${item.text}`)].join(`\n`));
</script>

<template>
    <span role="img" class="flex shrink-0 items-center gap-0.5 text-sm text-faint" :aria-label="every" data-could-do v-tooltip.bottom.lines="every">
        <Icon name="list-check" />
        <span class="text-2xs leading-none tabular-nums" aria-hidden="true">{{ items.length }}</span>
    </span>
</template>
