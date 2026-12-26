<!-- One fact of the board's peek: its name and what it comes to, lit while the pointer is on its mark on the card. -->
<script setup lang="ts">
defineProps<{ label: string; lit: boolean; mono?: boolean | undefined }>();
</script>

<template>
    <div class="-mx-1.5 flex items-baseline gap-3 rounded-md px-1.5 py-0.5 transition-colors" :class="lit ? `bg-content/10` : ``" :data-lit="lit ? `` : undefined">
        <dt class="w-20 shrink-0 text-subtle">{{ label }}</dt>
        <dd class="min-w-0 flex-1 text-content" :class="mono ? `break-all font-mono` : `break-words`"><slot /></dd>
    </div>
</template>
