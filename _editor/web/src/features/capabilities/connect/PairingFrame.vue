<script setup lang="ts">
import { Modal } from "@intentic/ui";

// Where a pairing step is shown: a dialog of its own, or (`inline`) under the row of the connection it pairs, where
// the row already names the connection, so only the instruction, the step and its last button are drawn, or (`bare`)
// inside a dialog with a head and a foot of its own, which wants the step alone (features/sandbox/devices/add). The
// step's own content is the same in all three.

const { inline = false, bare = false } = defineProps<{
    open: boolean;
    inline?: boolean;
    bare?: boolean;
    header: string;
    description?: string | undefined;
}>();

const emit = defineEmits<{ "update:open": [open: boolean] }>();
</script>

<template>
    <Modal v-if="!inline && !bare" :open="open" size="lg" :header="header" :description="description" @update:open="emit(`update:open`, $event)">
        <template v-if="$slots[`description`]" #description><slot name="description" /></template>
        <slot />
        <template #footer><slot name="footer" /></template>
    </Modal>
    <!-- `text-sm`: the dialog's body size, which the step's own content is written against. -->
    <section v-else-if="open || bare" class="flex flex-col gap-3 text-sm" :aria-label="header">
        <p v-if="description !== undefined || $slots[`description`]" class="text-content">
            <slot name="description">{{ description }}</slot>
        </p>
        <slot />
        <div v-if="!bare" class="flex justify-end"><slot name="footer" /></div>
    </section>
</template>
