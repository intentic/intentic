<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// The bar under a diff read on a phone, at the thumb: what the list offered for this file (the slot) and the files on
// either side of it, so a pass over many files never goes back to the list between them.

const t = useT();

defineProps<{
    /** Where the open file stands among them, from 0. */
    index: number;
    total: number;
}>();
const emit = defineEmits<{ step: [delta: 1 | -1] }>();
</script>

<template>
    <div class="flex min-h-14 shrink-0 items-center gap-2 border-t border-line bg-card py-1.5 pl-3 pr-1.5">
        <slot />
        <div v-if="total > 1" class="ml-auto flex shrink-0 items-center">
            <button
                type="button"
                :class="ui.iconButton({ size: `xl` }, `disabled:opacity-40`)"
                :disabled="index <= 0"
                :aria-label="t(`agents.agentReviewPanel.previousFile`)"
                @click="emit(`step`, -1)"
            >
                <Icon name="chevron-left" class="text-base" />
            </button>
            <span class="min-w-10 text-center text-xs tabular-nums text-muted">{{ index + 1 }}/{{ total }}</span>
            <button
                type="button"
                :class="ui.iconButton({ size: `xl` }, `disabled:opacity-40`)"
                :disabled="index >= total - 1"
                :aria-label="t(`agents.agentReviewPanel.nextFile`)"
                @click="emit(`step`, 1)"
            >
                <Icon name="chevron-right" class="text-base" />
            </button>
        </div>
    </div>
</template>
