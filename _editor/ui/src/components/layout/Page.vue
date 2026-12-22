<!-- Centered, width-constrained page shell: `content` for rows, settings and forms, `wide` for a grid, a table or a map, `full` for what runs sideways. -->
<script setup lang="ts">
withDefaults(defineProps<{ width?: `content` | `wide` | `full` }>(), { width: `content` });
</script>

<template>
    <div class="ui-page" :data-width="width">
        <slot />
    </div>
</template>
