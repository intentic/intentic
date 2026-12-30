<!-- Where files carried over a pane will land: drawn over the whole of it, taking no pointer. -->
<script setup lang="ts">
import Icon from "../primitives/Icon.vue";

const { label } = defineProps<{
    /** What a drop does here. Left out (a tree, a tab strip) the edge says it alone, and the pane stays readable. */
    label?: string | undefined;
}>();
</script>

<template>
    <div class="ui-drop-zone pointer-events-none absolute inset-2 z-30" :class="label !== undefined && `ui-drop-zone-said`">
        <template v-if="label !== undefined">
            <Icon name="upload" class="text-2xl text-accent" aria-hidden="true" />
            <p class="text-sm font-medium text-content">{{ label }}</p>
        </template>
    </div>
</template>
