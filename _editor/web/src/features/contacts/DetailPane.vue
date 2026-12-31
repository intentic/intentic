<script setup lang="ts">
import { useDevice, useScrollReset } from "@intentic/ui";
import { ref } from "vue";

// A DOCUMENT PANE THAT IS READ DOWN rather than talked in (adding a contact, answering a request): its head stands still
// and everything under it scrolls, with the scrollbar at the pane's own edge and the last row running to the pane's
// foot. It is the whole of a <SplitView> pane that bleeds (`detailBleeds`), so it pads and caps its own column. On a phone
// its first line is the height of a conversation's bar, so the way back is under the same thumb on every one of them.

const { scrollKey = undefined } = defineProps<{
    /** What is shown: another one starts at the top. */
    scrollKey?: unknown;
}>();

const { mobile } = useDevice();
const body = ref<HTMLElement>();
useScrollReset(body, () => scrollKey);
</script>

<template>
    <section class="flex min-h-0 flex-1 flex-col">
        <!-- The head keeps the room a scrollbar takes too, on both sides as the body does, so the two columns stand on the same
             lines whatever a browser's bar measures. -->
        <div class="shrink-0 overflow-hidden px-[calc(var(--ui-page-gutter)-6px)] [scrollbar-gutter:stable_both-edges]" :class="mobile ? `` : `pt-(--ui-page-padding)`">
            <header class="mx-auto flex w-full max-w-page-wide flex-col gap-3 border-b border-line-subtle pb-3"><slot name="head" /></header>
        </div>
        <div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[calc(var(--ui-page-gutter)-6px)] [scrollbar-gutter:stable_both-edges]" data-detail-scroll>
            <div ref="body" class="@container mx-auto w-full max-w-page-wide pt-5 pb-(--ui-page-padding)"><slot /></div>
        </div>
    </section>
</template>
