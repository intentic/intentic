<!-- A column docked beside the page it serves (a view's index, a file tree): its edge drags to size it, and drawn past half
     its floor it tucks into a bar where it stood, wearing its name. A press on the bar, or drawing its edge back out, brings it
     back as it was left. -->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch, watchPostEffect } from "vue";
import ResizeSeam from "./ResizeSeam.vue";
import { toAppPx, toScreenPx, uiLength } from "../../composables/appPixels.js";
import { useT } from "../../i18n/index.js";
import { turn } from "../../motion/turn.js";

// A BAR RATHER THAN A BOOKMARK (the chat's, on the window's edge). This column stands between the shell's rail and the
// page: a bookmark there would float over the page's own first words and beside the rail's icons read as one more of them.
// A bar takes the line the column's edge had, as the spine of a page under the chat does (web's PageSpine.vue).

const {
    title,
    min,
    max,
    reset,
    keep,
    drawnAs = undefined,
    resizable = true,
    viewport = undefined,
    columnClass = ``,
    keys = undefined,
    note = undefined,
} = defineProps<{
    /** What the column is, as its head says it: the bar wears it. */
    title: string;
    /** In app pixels (appPixels.ts), as the width is. `reset` is what a double-click on the edge goes back to. */
    min: number;
    max: number;
    reset: number;
    /** What the page beside it keeps: in a pane too narrow for both, the column gives way down to `min`. */
    keep: number;
    /** The width as CSS, where something page-wide holds it (indexColumn.ts); the model's own otherwise. */
    drawnAs?: string;
    /** Off, the caller's classes size the column, which then neither drags nor tucks away: a drawer over the page. */
    resizable?: boolean;
    /** The height of what scrolls, where the column stretches past it: the bar's name and the edge's grip stay in sight. */
    viewport?: string | undefined;
    /** On the column's own box, not the bar's. */
    columnClass?: string;
    /** On the bar's hover: the chord that brings the column back, and why it is away where the reader did not put it there. */
    keys?: string | undefined;
    note?: string | undefined;
}>();

/** App pixels. */
const width = defineModel<number>("width", { required: true });
const tucked = defineModel<boolean>("tucked", { required: true });

const t = useT();

const BAR_PX = 32;

const shut = computed(() => resizable && tucked.value);
// Mounted from its first showing on, away or not: it comes back scrolled and typed into as it was, and a column away since
// the page loaded costs nothing.
const opened = ref(!shut.value);
watch(shut, (now) => (opened.value ||= !now));

const root = ref<HTMLElement>();
const column = ref<HTMLElement>();
const bar = ref<HTMLButtonElement>();

// How wide the pane lets it be, read as the pointer or the keyboard reaches the edge: the only moment it is asked.
const room = shallowRef(Number.POSITIVE_INFINITY);
const measure = (): void => {
    const pane = root.value?.parentElement?.clientWidth ?? 0;
    room.value = pane > 0 ? toAppPx(pane) - keep : Number.POSITIVE_INFINITY;
};
const widest = computed(() => Math.max(min, Math.min(max, Math.floor(room.value))));
const fit = (px: number): number => Math.max(min, Math.min(px, widest.value));

// The width is written onto the element, not drawn by the template, so a drag moves the column and redraws nothing in it.
const dragged = shallowRef<number | undefined>(undefined);
const drawn = computed(() => {
    if (!resizable) {
        return ``;
    }
    if (shut.value) {
        return uiLength(BAR_PX);
    }
    return dragged.value === undefined
        ? `clamp(${uiLength(min)}, ${drawnAs ?? uiLength(width.value)}, calc(100% - ${uiLength(keep)}))`
        : uiLength(dragged.value);
});
watchPostEffect(() => {
    if (root.value !== undefined) {
        root.value.style.width = drawn.value;
    }
});

// Under half its floor it tucks away, and drawn back out it returns, both under the pointer: a drag that went too far undoes
// itself on the way back, as the side panel's does (web's shell/side/sideEdge.ts).
const tucksAt = (px: number): boolean => px < min / 2;
const seam = computed<number>({
    get: () => toScreenPx(shut.value ? BAR_PX : fit(width.value)),
    set: (screenPx) => {
        const px = toAppPx(screenPx);
        tucked.value = tucksAt(px);
        if (!tucksAt(px)) {
            width.value = Math.round(fit(px));
        }
    },
});
const preview = (screenPx: number | undefined): void => {
    if (screenPx === undefined) {
        dragged.value = undefined;
        return;
    }
    const px = toAppPx(screenPx);
    tucked.value = tucksAt(px);
    dragged.value = fit(px);
};

// Only a press slides the column in: one drawn out by its edge is already under the pointer.
const arriving = ref(false);
const focusBar = (): void => void nextTick(() => bar.value?.focus({ preventScroll: true }));
// By a press it slides out behind its edge as the page takes the room, and back in from it (../../motion/turn.ts). The
// button pressed goes with the column, so the keyboard goes on to the bar that stands in for both.
const panel = useId();
const tuckAway = (): void =>
    void turn(
        () => {
            tucked.value = true;
            focusBar();
        },
        { panel },
    );
const bringBack = (): void =>
    void turn(
        () => {
            arriving.value = true;
            tucked.value = false;
            void nextTick(() => column.value?.focus({ preventScroll: true }));
        },
        { panel },
    );
// Whatever tucks it away (the edge, a chord, the page itself), a keyboard that was in it goes on from the bar.
watch(shut, (now) => {
    arriving.value &&= !now;
    if (now && column.value?.contains(column.value.ownerDocument.activeElement) === true) {
        focusBar();
    }
});

defineExpose({ toggle: () => (shut.value ? bringBack() : tuckAway()) });
</script>

<template>
    <!-- `ui-side-pane` is the hook a look dresses every column docked beside the rail by (sanctum.css). -->
    <!-- The panel that folds is the whole of it, its ground with it: what stands on it alone, sliding, let the page read through. -->
    <aside ref="root" :data-turn-panel="shut ? undefined : `${panel}@left`" class="ui-side-pane ui-pane-edge flex shrink-0 bg-card">
        <div
            v-if="opened"
            v-show="!shut"
            ref="column"
            tabindex="-1"
            class="relative flex min-w-0 flex-1 flex-col focus:outline-none"
            :class="[columnClass, arriving ? `ui-enter ui-enter-from-start` : ``]"
        >
            <slot :tuck-away="tuckAway" />
        </div>
        <!-- The whole height is the press. Its chevron stands on the line the column's name had. -->
        <button
            v-if="shut"
            ref="bar"
            type="button"
            class="flex min-w-0 flex-1 flex-col items-center text-muted transition-colors hover:bg-overlay hover:text-content"
            aria-expanded="false"
            :aria-label="t(`ui.sideColumn.show`, { title })"
            v-tooltip.right="{ title: t(`ui.sideColumn.show`, { title }), keys, note }"
            @click="bringBack"
        >
            <span
                class="flex min-h-0 max-w-full flex-col items-center gap-1.5 pt-(--ui-page-padding) pb-4"
                :class="viewport === undefined ? `max-h-full` : `sticky top-0`"
                :style="viewport === undefined ? undefined : { maxHeight: viewport }"
            >
                <span class="flex h-8 shrink-0 items-center"><Icon name="chevrons-right" class="text-xs" /></span>
                <span class="min-h-0 truncate text-xs [writing-mode:vertical-rl]">{{ title }}</span>
            </span>
        </button>
        <ResizeSeam
            v-if="resizable"
            v-model="seam"
            :min="toScreenPx(BAR_PX)"
            :max="toScreenPx(widest)"
            :reset="toScreenPx(reset)"
            :preview="preview"
            :title="t(`ui.resizeSeam.doubleClickResets`)"
            :class="viewport === undefined ? `` : `sticky top-0 self-start`"
            :style="viewport === undefined ? undefined : { height: viewport }"
            @pointerenter="measure"
            @focusin="measure"
        />
    </aside>
</template>
