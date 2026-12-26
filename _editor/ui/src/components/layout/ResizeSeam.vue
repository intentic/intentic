<!-- The drag strip between two panes that resizes one of them, via usePointerResize: pointer capture rather than window listeners.
     Under the pointer it shows a GRIP, a small neutral pill where the hand is, and never a line or a tint down the pane: the
     panes already meet in a quiet seam, and a lit one read as one more heavy border (2026-12-26, the owner). -->
<script setup lang="ts">
import { computed, onBeforeUnmount } from "vue";
import { usePointerResize } from "../../composables/usePointerResize.js";

const {
    axis = `x`,
    pane = `before`,
    place = `between`,
    min,
    max,
    reset,
    preview,
} = defineProps<{
    /** Which way the seam is dragged: `x` sizes a column, `y` sizes a row. */
    axis?: `x` | `y`;
    /** Which side of the seam the pane being sized is on: i.e. which way dragging makes it bigger. */
    pane?: `before` | `after`;
    /** `between`: in-flow, never moves the panes. `edge`: overlay for the other axis; needs a `relative` ancestor. */
    place?: `between` | `edge`;
    min: number;
    max: number;
    /** Double-click size. Absent ⇒ double-click does nothing, because there is no size to call the default. */
    reset?: number;
    /**
     * Draws the size while it is dragged, in place of the model: called once a frame with the size the pointer asks for,
     * then with `undefined` once the drag has ended and the model holds where it let go, which is the model's only write.
     * For a pane whose size is drawn by something that redraws a lot around it (the shell's grid): the drag then moves
     * the pane and nothing else. Without it the model itself is written, once a frame.
     */
    preview?: (size: number | undefined) => void;
}>();

const size = defineModel<number>({ required: true });

let origin = 0;
let began = 0;
// The size the pointer last asked for; the frame that will draw it, so a burst of moves draws once; and the size last
// written to the model, which a parent's v-model hands back only once it has redrawn, so the model is no witness to it.
let asked: number | undefined;
let frame = 0;
let written = 0;
// The preview the drag started with, which sees it through to its release: one swapped out mid-drag (the pane changed
// arrangement under the pointer) would otherwise never be told the drag ended, and draw its last size for good.
let previewing: typeof preview;

const clamp = (px: number): number => Math.min(max, Math.max(min, px));

const along = (event: PointerEvent): number => (axis === `x` ? event.clientX : event.clientY);

// Pointer moves arrive faster than frames, and each write lays the page out: only the newest move is drawn, once a frame.
const draw = (): void => {
    frame = 0;
    if (asked === undefined) {
        return;
    }
    if (previewing === undefined) {
        written = asked;
        size.value = asked;
        return;
    }
    previewing(asked);
};

// usePointerResize owns text selection, capture, and safe double-release; this adds only the seam's arithmetic.
const {
    resizing,
    start,
    move,
    end: endPointer,
} = usePointerResize(
    (event) => {
        const moved = along(event) - origin;
        asked = clamp(began + (pane === `before` ? moved : -moved));
        frame ||= requestAnimationFrame(draw);
    },
    (event) => {
        origin = along(event);
        began = size.value;
        written = began;
        asked = undefined;
        previewing = preview;
        // Document takes the seam's cursor and stops selecting text for the drag; capture only keeps events here.
        document.body.style.cursor = axis === `x` ? `col-resize` : `row-resize`;
        document.body.style.userSelect = `none`;
    },
);

const releaseDocument = (): void => {
    document.body.style.cursor = ``;
    document.body.style.userSelect = ``;
};

// Where the pointer let go becomes the model's, before the gesture ends: the preferences the gesture held are then
// written with it, and the work it held back measures it.
const commit = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
    const final = asked;
    asked = undefined;
    if (final !== undefined && final !== written) {
        written = final;
        size.value = final;
    }
    const ending = previewing;
    previewing = undefined;
    ending?.(undefined);
};

// Guarded on `resizing` so the cursor is undone once: pointerup then pointercancel both reach here.
const end = (event: PointerEvent): void => {
    if (!resizing.value) {
        return;
    }
    commit();
    endPointer(event);
    releaseDocument();
};

// The grip stands where the pointer is along the seam, as a share of its length, so it holds at any interface scale. Held
// still through a drag, where it was taken. Written to the element, not to state: following the pointer redraws nothing else.
const follow = (event: PointerEvent): void => {
    if (resizing.value) {
        return;
    }
    const seam = event.currentTarget as HTMLElement;
    const { left, top, width, height } = seam.getBoundingClientRect();
    const share = axis === `x` ? (event.clientY - top) / height : (event.clientX - left) / width;
    seam.style.setProperty(`--grip`, `${(share * 100).toFixed(2)}%`);
};

const onPointermove = (event: PointerEvent): void => {
    follow(event);
    move(event);
};

// A drag interrupted by the pane unmounting must not leave the document uncursored and unselectable, nor a preview drawn.
// Only clear document styles when THIS seam is actively resizing so an idle seam unmounting never breaks another drag.
onBeforeUnmount(() => {
    if (resizing.value) {
        commit();
        releaseDocument();
    }
});

// Keyboard resizing on the window splitter: Arrow keys move by 16px (64px with Shift), Home/End hit bounds, Enter resets.
const onKeydown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
    }
    const step = event.shiftKey ? 64 : 16;
    const sign = pane === `before` ? 1 : -1;
    let next: number | undefined;
    if (axis === `x` && (event.key === `ArrowRight` || event.key === `ArrowLeft`)) {
        next = clamp(size.value + (event.key === `ArrowRight` ? step : -step) * sign);
    } else if (axis === `y` && (event.key === `ArrowDown` || event.key === `ArrowUp`)) {
        next = clamp(size.value + (event.key === `ArrowDown` ? step : -step) * sign);
    } else if (event.key === `Home`) {
        next = min;
    } else if (event.key === `End`) {
        next = max;
    } else if (event.key === `Enter` && reset !== undefined) {
        next = clamp(reset);
    }
    if (next !== undefined) {
        event.preventDefault();
        size.value = next;
    }
};

// Full literal classes, never composed, so Tailwind's scanner sees them; `edge` derives its side from props.
const SHAPE = {
    "between-x": `relative shrink-0 -mx-0.75 w-1.5 cursor-col-resize`,
    "between-y": `relative shrink-0 -my-0.75 h-1.5 cursor-row-resize`,
    "edge-x-after": `absolute inset-y-0 left-0 w-1.5 cursor-col-resize`,
    "edge-x-before": `absolute inset-y-0 right-0 w-1.5 cursor-col-resize`,
    "edge-y-after": `absolute inset-x-0 top-0 h-1.5 cursor-row-resize`,
    "edge-y-before": `absolute inset-x-0 bottom-0 h-1.5 cursor-row-resize`,
} as const;

// The grip across the strip: centred on the line where the panes meet, which is the strip's middle in flow and its outer
// side on an edge.
const GRIP_ACROSS: Record<keyof typeof SHAPE, string> = {
    "between-x": `inset-x-px`,
    "between-y": `inset-y-px`,
    "edge-x-after": `-left-0.5 w-1`,
    "edge-x-before": `-right-0.5 w-1`,
    "edge-y-after": `-top-0.5 h-1`,
    "edge-y-before": `-bottom-0.5 h-1`,
};

const kind = computed<keyof typeof SHAPE>(() => (place === `between` ? `between-${axis}` : `edge-${axis}-${pane}`));

// And along it: kept half a dragged grip clear of the seam's ends, so it is never cut. The keyboard's stands in the middle.
const GRIP_ALONG = {
    x: `top-[clamp(2.25rem,var(--grip,50%),calc(100%-2.25rem))] -translate-y-1/2 group-focus-visible/seam:top-1/2`,
    y: `left-[clamp(2.25rem,var(--grip,50%),calc(100%-2.25rem))] -translate-x-1/2 group-focus-visible/seam:left-1/2`,
} as const;

// At rest it is gone, and it waits a moment before it comes, so a pointer crossing from pane to pane raises nothing.
const GRIP_REST = {
    x: `h-13 scale-y-40 opacity-0 group-hover/seam:scale-y-100 group-hover/seam:opacity-100 group-hover/seam:delay-120 group-focus-visible/seam:scale-y-100 group-focus-visible/seam:opacity-100`,
    y: `w-13 scale-x-40 opacity-0 group-hover/seam:scale-x-100 group-hover/seam:opacity-100 group-hover/seam:delay-120 group-focus-visible/seam:scale-x-100 group-focus-visible/seam:opacity-100`,
} as const;
const GRIP_HELD = { x: `h-18`, y: `w-18` } as const;
</script>

<template>
    <!-- `between`: 6px to hit, 0px to lay out—the negative margin cancels the width so a seam never moves the panes. Above the
         shade a pane casts along this edge (z-21, `.ui-pane-edge`, `.side-over`), which would darken half the grip. -->
    <div
        role="separator"
        tabindex="0"
        :aria-orientation="axis === `x` ? `vertical` : `horizontal`"
        :aria-valuemin="min"
        :aria-valuemax="max"
        :aria-valuenow="Math.round(size)"
        class="group/seam z-22 touch-none focus-visible:outline-none"
        :class="SHAPE[kind]"
        @pointerenter="follow"
        @pointerdown="start"
        @pointermove="onPointermove"
        @pointerup="end"
        @pointercancel="end"
        @keydown="onKeydown"
        @dblclick="reset !== undefined && (size = reset)"
    >
        <span
            aria-hidden="true"
            data-seam-grip
            class="pointer-events-none absolute rounded-full transition-[opacity,scale,width,height,background-color] duration-(--motion-base) group-focus-visible/seam:bg-accent"
            :class="[GRIP_ACROSS[kind], GRIP_ALONG[axis], resizing ? [GRIP_HELD[axis], `bg-content/70`] : [GRIP_REST[axis], `bg-content/50`]]"
        ></span>
    </div>
</template>
