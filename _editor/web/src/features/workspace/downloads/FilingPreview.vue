<script setup lang="ts">
import type { FilingTrial } from "@intentic/sandbox-contract/schemas/filing";
import { useT } from "@intentic/ui/i18n";

const { changes } = defineProps<{ changes: NonNullable<FilingTrial[`changes`]> }>();
const t = useT();
</script>

<template>
    <ul class="flex flex-col gap-1 text-xs" data-reformat-preview>
        <li v-for="({ before, after, folder, width, strip }, index) in changes" :key="index" class="min-w-0">
            <div class="truncate text-muted" :title="before">{{ before }}</div>
            <div class="flex items-center gap-1 text-content">
                <span aria-hidden="true">→</span>
                <span class="min-w-0 truncate" :title="`${folder}/${after}`">{{ folder }}/{{ after }}</span>
                <span v-if="width" class="shrink-0 text-muted">· {{ t(`downloads.filing.pixelWidth`, { width }) }}</span>
                <span v-if="strip" class="shrink-0 text-muted">· {{ t(`downloads.filing.stripped`) }}</span>
            </div>
        </li>
    </ul>
</template>
