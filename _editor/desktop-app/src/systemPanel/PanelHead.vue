<script setup lang="ts">
// A panel's first lines: what it is about and how that stands, as the clock's inbox and the account's menu beside it begin.
const { title, note } = defineProps<{ title: string; note?: string }>();
</script>

<template>
    <header class="flex items-baseline gap-3">
        <div class="min-w-0 flex-1">
            <h2 class="text-sm font-medium text-content">{{ title }}</h2>
            <p v-if="note" class="mt-0.5 text-xs text-muted">{{ note }}</p>
        </div>
        <slot />
    </header>
</template>
