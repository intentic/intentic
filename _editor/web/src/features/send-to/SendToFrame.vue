<!-- Where the panel stands: hanging off the press that asked, or centred where that press is gone (a menu that has closed). A
     phone has its sheet either way. -->
<script setup lang="ts">
import { Modal, ResponsiveOverlay, useDevice } from "@intentic/ui";
import { onMounted, ref, watch } from "vue";

defineProps<{ anchor: HTMLElement | undefined; header: string }>();
const emit = defineEmits<{ close: [] }>();
defineSlots<{ default(): unknown }>();

const { mobile } = useDevice();

// Opened once mounted, as a popover places itself on the change to open; put away, the host unmounts it.
const open = ref(false);
onMounted(() => {
    open.value = true;
});
watch(open, (now, was) => {
    if (was && !now) {
        emit(`close`);
    }
});
</script>

<template>
    <ResponsiveOverlay
        v-if="anchor || mobile"
        v-model="open"
        :anchor="anchor"
        :header="header"
        side="bottom"
        cross="end"
        panel-class="w-pop"
        padded
        titled
        ><slot
    /></ResponsiveOverlay>
    <Modal v-else v-model:open="open" size="sm" :header="header"><slot /></Modal>
</template>
