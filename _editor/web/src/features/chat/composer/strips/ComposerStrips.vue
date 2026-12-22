<!-- The strips over the composer, one at a time by priority (composerStrips.ts), with a quiet "2 more" opening the rest. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, type VNode, watch } from "vue";
import { type ComposerStrip, STRIP_SEATS, stripsDrawn } from "./composerStrips";

// Each strip is a slot named for its seat, and decides by itself whether it shows (a notice with nothing to say draws
// nothing, the dock with no line hides its frame): which ones stand is read off the page, a seat standing when something
// in it is drawn, so no strip has to tell this one its own rule twice. The seats are `contents`, so a strip is a row of
// the footer's own column, spaced by its gap, and an empty seat costs nothing.

const t = useT();

defineSlots<Partial<Record<ComposerStrip, () => VNode[]>>>();

const root = ref<HTMLElement>();
const present = ref<readonly ComposerStrip[]>([]);
const open = ref(false);

// A seat stands when anything in it is drawn: a strip that shows nothing leaves a comment, or an element it hides itself.
const standing = (seat: Element): boolean => [...seat.children].some((child) => getComputedStyle(child).display !== `none`);
const measure = (): void => {
    const seats = root.value === undefined ? [] : [...root.value.querySelectorAll<HTMLElement>(`:scope > [data-strip]`)];
    const now = seats.filter(standing).flatMap((seat) => STRIP_SEATS.find((strip) => strip === seat.dataset[`strip`]) ?? []);
    if (now.join(",") !== present.value.join(",")) {
        present.value = now;
    }
};
// Once a frame, in the frame that draws them: a computed style read as each strip changes made the browser work the whole
// page's styles out again in the middle of whatever else was being drawn (up to 24ms a time as a page opened, 2026-12-22).
let reading = 0;
const read = (): void => {
    reading ||= requestAnimationFrame(() => {
        reading = 0;
        measure();
    });
};
let watcher: MutationObserver | undefined;
onMounted(() => {
    read();
    watcher = new MutationObserver(read);
    if (root.value !== undefined) {
        watcher.observe(root.value, { childList: true, subtree: true, attributes: true, attributeFilter: [`class`, `style`, `hidden`] });
    }
});
onBeforeUnmount(() => {
    watcher?.disconnect();
    cancelAnimationFrame(reading);
});

const shown = computed(() => stripsDrawn(present.value, open.value));
// Opened, the rest stay open until there is one strip or none left to fold again.
watch(
    () => present.value.length,
    (count) => {
        if (count <= 1) {
            open.value = false;
        }
    },
);
</script>

<template>
    <div ref="root" class="contents" data-composer-strips>
        <!-- Over the strip standing against the box, so what it opens comes in above it, the least pressing furthest away. -->
        <button
            v-if="shown.folded > 0 || open"
            type="button"
            :class="ui.textButton({ tone: `subtle`, size: `xs` }, `flex items-baseline self-end px-1`)"
            :aria-expanded="open"
            data-strips-more
            @click="open = !open"
        >
            {{ open ? t(`chat.composerStrips.less`) : t(`chat.composerStrips.more`, { count: shown.folded }) }}
            <Icon :name="open ? `chevron-down` : `chevron-up`" class="text-2xs" />
        </button>
        <div v-for="seat in STRIP_SEATS" :key="seat" :data-strip="seat" :class="shown.drawn.has(seat) || present.length === 0 ? `contents` : `hidden`">
            <slot :name="seat" />
        </div>
    </div>
</template>
