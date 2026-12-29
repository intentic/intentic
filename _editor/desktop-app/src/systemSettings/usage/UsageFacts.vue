<script setup lang="ts">
import type { Fact } from "./usageWords";

// A few figures, each after what it is: on one line that wraps where it ends, or in `columns` where there are too many to
// find one on a line.

const { facts, columns = false } = defineProps<{ facts: readonly Fact[]; columns?: boolean }>();
</script>

<template>
    <dl v-if="facts.length > 0" class="gap-y-1 text-2xs" :class="columns ? `grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-8` : `flex flex-wrap gap-x-5`">
        <div v-for="fact in facts" :key="fact.key" :data-fact="fact.key" class="flex gap-1.5" :class="columns && `justify-between`">
            <dt class="text-muted">{{ fact.label }}</dt>
            <dd class="text-content tabular-nums">{{ fact.value }}</dd>
        </div>
    </dl>
</template>
