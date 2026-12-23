<!-- What the reader answers, giving way to the reply and its buttons where the screen is low: it scrolls, and fades at its
     foot while there is more of it below, so a cut never reads as the end. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

const box = useTemplateRef<HTMLElement>(`box`);
const body = useTemplateRef<HTMLElement>(`body`);
const more = ref(false);
const measure = (): void => {
    const element = box.value;
    more.value = element !== null && Math.ceil(element.scrollTop + element.clientHeight) < element.scrollHeight - 1;
};

let observer: ResizeObserver | undefined;
onMounted(() => {
    // A component test's DOM has none: nothing there is laid out to measure either.
    if (!(`ResizeObserver` in globalThis)) {
        return;
    }
    observer = new ResizeObserver(measure);
    for (const element of [box.value, body.value]) {
        if (element !== null) {
            observer.observe(element);
        }
    }
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
    <div
        ref="box"
        class="min-h-0 overflow-y-auto"
        :class="more && `[mask-image:linear-gradient(to_bottom,#000_calc(100%-2.5rem),transparent)]`"
        @scroll.passive="measure"
    >
        <div ref="body"><slot /></div>
    </div>
</template>
