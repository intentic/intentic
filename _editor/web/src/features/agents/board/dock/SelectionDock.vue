<!-- THE SELECTED SESSION, WHILE ITS CARD IS OUT OF SIGHT: one line of the card at the edge of its lane it went past, in the
     card's own selected look, pointing the way there (selectionDock.ts). Pressed, it brings the card back. Its seat is a line of
     no height over the lane, so it moves nothing as it comes and goes. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";

defineProps<{
    title: string;
    edge: `above` | `below`;
    // A lane too narrow for words keeps the arrow alone (boardGrid.ts `CardFit`).
    wordless?: boolean;
}>();
const emit = defineEmits<{ show: [] }>();

const t = useT();
</script>

<template>
    <button
        type="button"
        class="session-card session-card-on absolute inset-x-0 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-left shadow-lg motion-safe:animate-[ui-fade-in_0.15s_ease-out]"
        :class="[edge === `above` ? `top-0` : `bottom-1`, wordless ? `justify-center` : ``]"
        :aria-label="t(`agents.selectionDock.show`, { title })"
        data-selection-dock
        :data-edge="edge"
        @click="emit(`show`)"
    >
        <Icon :name="edge === `above` ? `arrow-up` : `arrow-down`" class="shrink-0 text-2xs text-link" />
        <span v-if="!wordless" class="min-w-0 truncate text-xs font-semibold text-content" aria-hidden="true">{{ title }}</span>
    </button>
</template>
