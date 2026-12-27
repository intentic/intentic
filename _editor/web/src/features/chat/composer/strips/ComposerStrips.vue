<!-- The strips over the composer, one at a time by priority (composerStrips.ts), the rest an icon each. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, type VNode, watchEffect } from "vue";
import type { Dock } from "../../panel/dock/dockSeats";
import { type ComposerStrip, STRIP_ICONS, STRIP_SEATS, stripDrawn, type StripPick } from "./composerStrips";

// Each strip is a slot named for its seat, and decides by itself whether it shows (a notice with nothing to say draws
// nothing, the dock with no line hides its frame): which ones stand is read off the page, a seat standing when something
// in it is drawn, so no strip has to tell this one its own rule twice. The seats are `contents`, so a strip is a row of
// the footer's own column, spaced by its gap, and an empty seat costs nothing.

const t = useT();

/** The dock among the strips, whose own icons these stand beside. */
const { dock } = defineProps<{ dock?: Dock }>();
/** `rail`: the icons, over the strip that stands where the dock is not there to carry them. */
defineSlots<Partial<Record<ComposerStrip | `rail`, () => VNode[]>>>();

const root = ref<HTMLElement>();
const present = ref<readonly ComposerStrip[]>([]);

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

const picked = ref<StripPick>();
const drawn = computed(() => stripDrawn(present.value, picked.value, picked.value !== undefined && dock?.news(picked.value.asked) === true));
const bring = (strip: ComposerStrip): void => {
    picked.value = { strip, beside: present.value, asked: dock?.asked() ?? [] };
};
// Beside the dock's own icons, wherever those are drawn: on its line while it stands, here while another strip does.
const marks = computed(() =>
    STRIP_SEATS.toReversed().flatMap((strip) =>
        strip === `dock` || !present.value.includes(strip)
            ? []
            : [{ key: strip, icon: STRIP_ICONS[strip], label: t(`chat.composerStrips.name.${strip}`), on: strip === drawn.value, press: () => bring(strip) }],
    ),
);
watchEffect(() => {
    if (dock !== undefined) {
        dock.strips.value = { marks: marks.value, bring: () => bring(`dock`) };
    }
});
const rail = computed(() => drawn.value !== `dock` && present.value.length > 1);
</script>

<template>
    <div ref="root" class="contents" data-composer-strips>
        <!-- Over the strip that stands, where the dock is not there to carry them. -->
        <div v-if="rail" class="-mb-1 flex justify-end px-1" data-strips-rail><slot name="rail" /></div>
        <div v-for="seat in STRIP_SEATS" :key="seat" :data-strip="seat" :class="seat === drawn || present.length === 0 ? `contents` : `hidden`">
            <slot :name="seat" />
        </div>
    </div>
</template>
