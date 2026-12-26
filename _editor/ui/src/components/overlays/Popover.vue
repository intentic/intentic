<!-- PrimeVue's popover, which a phone's back closes: it left the page under an open one. -->
<script setup lang="ts">
import PrimePopover from "primevue/popover";
import { computed, ref } from "vue";
import { useBackDismiss } from "../../composables/useBackDismiss.js";
import { useDevice } from "../../composables/useDevice.js";

type Panel = InstanceType<typeof PrimePopover>;

const panel = ref<Panel>();
const open = ref(false);
const { mobile } = useDevice();
useBackDismiss(computed({ get: () => mobile.value && open.value, set: () => panel.value?.hide() }));

defineExpose({
    toggle: (event: Event, target?: unknown): void => panel.value?.toggle(event, target),
    show: (event: Event, target?: unknown): void => panel.value?.show(event, target),
    hide: (): void => panel.value?.hide(),
    alignOverlay: (): void => panel.value?.alignOverlay(),
});
</script>

<template>
    <PrimePopover ref="panel" @show="open = true" @hide="open = false"><slot /></PrimePopover>
</template>
