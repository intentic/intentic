<!-- A settings row's value as the press that opens what changes it: the box the kit's <Picker> wears, for a value whose
     choices are more than a list of names (a folder tree, a model ladder, repositories with their sizes). -->
<script setup lang="ts">
const { open, disabled = false } = defineProps<{ open: boolean; disabled?: boolean }>();
const emit = defineEmits<{ press: [HTMLElement] }>();
</script>

<template>
    <!-- SAFETY: a listener on this very button, so its current target is the button. -->
    <button
        type="button"
        class="touch-target ui-field-box inline-flex max-w-64 min-w-0 cursor-pointer items-center gap-2 text-xs disabled:cursor-default"
        aria-haspopup="dialog"
        :aria-expanded="open"
        :disabled="disabled"
        @click="emit(`press`, $event.currentTarget as HTMLElement)"
    >
        <span class="flex min-w-0 items-center gap-2 truncate"><slot /></span>
        <Icon v-if="!disabled" name="chevron-down" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
    </button>
</template>
