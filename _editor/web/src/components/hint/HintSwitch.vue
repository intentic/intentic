<!-- A switch drawn small in an explainer's figure, off or on, in the shape every toggle in the editor has. A picture of one:
     it takes no press, and the lane it leads says what it stands for. -->
<script setup lang="ts">
defineProps<{ on?: boolean }>();
</script>

<template>
    <span
        class="inline-flex h-3 w-5 shrink-0 items-center rounded-full p-px"
        :class="on ? `justify-end bg-primary-fill` : `bg-line-strong`"
        aria-hidden="true"
        ><span class="size-2.5 rounded-full bg-card shadow-sm"
    /></span>
</template>
