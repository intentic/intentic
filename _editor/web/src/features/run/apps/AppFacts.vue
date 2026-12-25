<!-- What a dock says of one of its apps: how it runs here, where it opens, what it is doing now. -->
<script setup lang="ts">
defineProps<{ facts: readonly { readonly label: string; readonly value: string; readonly danger: boolean }[] }>();
</script>

<template>
    <dl class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
        <template v-for="fact in facts" :key="fact.label">
            <dt class="text-muted">{{ fact.label }}</dt>
            <dd class="break-words" :class="fact.danger ? `text-danger` : `text-content`">{{ fact.value }}</dd>
        </template>
    </dl>
</template>
