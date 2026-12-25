<!-- One fact about a secret, as a pair: what it is on the left, quiet, and its value on the right, where it is changed. On a
     row as narrow as a phone's the name stands above its value, which beside it had half the row and ran past its edge. -->
<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
    <div class="flex min-w-0 flex-col @sm:flex-row @sm:items-start @sm:gap-3">
        <dt class="shrink-0 pt-1 @sm:w-24 @sm:pb-1 text-xs leading-5 text-subtle">{{ label }}</dt>
        <dd class="flex min-w-0 flex-col @sm:flex-1"><slot /></dd>
    </div>
</template>
