<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ImageViewState } from "./imageView.js";
import type { Tip } from "../../lib/tooltip.js";
import { ui } from "../../lib/ui.js";
import { useT } from "../../i18n/index.js";
import { isApplePlatform } from "../../lib/input/keys.js";
import { useDevice } from "../../composables/useDevice.js";
import { restingScale, throwFrom } from "./imageTouch.js";

// The one surface that draws a picture (file viewer, SVG preview, both sides of a binary diff), so zoom, pan
// and the checkerboard match everywhere. Ctrl/pinch zooms about the pointer, not the whole app; dragging pans
// instead of triggering a native image drag, which Chromium types as a file drop.

// Under a finger it is a phone's picture viewer: edge to edge, pinch and double tap in place of the zoom bar, a long
// screenshot opened to be read, and a flick that carries on (imageTouch.ts).

const t = useT();
const { coarse } = useDevice();

const { src, view, opaque = false } = defineProps<{
    src: string;
    view?: ImageViewState;
    /** Nothing shows through it, a photo or a scanned page: the pane's own ground is behind it, and no checkerboard. */
    opaque?: boolean;
}>();
// Shared view for panes that must sync zoom (e.g. a diff); only deliberate moves publish, not internal ones.
// `error` is the picture this webview can't decode (a format it lacks, damaged bytes): the pane says so in place, and a
// viewer with another way to draw it (a converted copy) can swap `src` instead.
const emit = defineEmits<{ "update:view": [ImageViewState]; error: [] }>();

// Zoom range and the stops the +/- controls and keyboard step through, chosen to land exactly on ½, 1:1, 2×.
const MIN_SCALE = 0.02;
const MAX_SCALE = 32;
const STOPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
// Padding kept around a fitted image so it reads as a picture, not wallpaper.
const FIT_PADDING = 16;
const padding = computed(() => (coarse.value ? 0 : FIT_PADDING * 2));
// Wheel delta to zoom factor: a mouse notch (~100px) lands near 1.22×; trackpad pinches stay smooth.
const WHEEL_ZOOM = 0.002;
// deltaMode 1 is lines, 2 is pages: normalised to pixels so Firefox pans/zooms at the same rate as Chrome.
const LINE_HEIGHT = 16;

const viewport = ref<HTMLElement>();
// Set once the <img> decodes; everything below is inert until then.
const natural = ref<{ readonly w: number; readonly h: number }>();
// The pane's size, observed rather than measured once, so a resize (sidebar, diff layout, window) stays fitted.
const box = ref({ w: 0, h: 0 });
const scale = ref(1);
// Offset of the image's top-left inside the pane, in pane pixels.
const offset = ref({ x: 0, y: 0 });
// True while the view is the automatic fit; any deliberate zoom clears it, so a later resize re-fits it.
const fitted = ref(true);
const dragging = ref(false);
// The current `src` failed to decode; cleared with the next `src`.
const failed = ref(false);

// The zoom readout's hover: each pointer gesture beside what it does. ⌘ on a Mac, where a trackpad pinch zooms too.
const zoomKey = isApplePlatform() ? `⌘` : t(`ui.keys.ctrl`);
const gestures = computed((): Tip => ({
    title: t(`ui.imageView.gestures`),
    rows: [
        { label: t(`ui.imageView.modifierScroll`, { key: zoomKey }), value: t(`ui.imageView.zoom`) },
        { label: t(`ui.imageView.drag`), value: t(`ui.imageView.pan`) },
        { label: t(`ui.imageView.doubleClick`), value: t(`ui.imageView.fit`) },
    ],
}));

const fitScale = computed(() => {
    const size = natural.value;
    if (size === undefined || box.value.w === 0) {
        return 1;
    }
    const pane = { w: Math.max(box.value.w - padding.value, 1), h: Math.max(box.value.h - padding.value, 1) };
    // Fit tops out at 1:1, so a tiny image is never blown up past its actual size.
    return coarse.value ? restingScale(size, pane) : Math.min(1, pane.w / size.w, pane.h / size.h);
});
const rendered = computed(() => ({ w: (natural.value?.w ?? 0) * scale.value, h: (natural.value?.h ?? 0) * scale.value }));
// Whether anything is off-screen to reach; decides the cursor and whether a plain wheel is ours or the page's.
const pannable = computed(() => rendered.value.w > box.value.w + 1 || rendered.value.h > box.value.h + 1);
const percent = computed(() => Math.round(scale.value * 100));
const atNatural = computed(() => Math.abs(scale.value - 1) < 0.005);

const clampScale = (value: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

// Coalesce high-frequency pointermove / wheel view publishes to one per animation frame so a synced two-pane diff
// never re-renders both panes synchronously on every raw input event.
let publishFrame = 0;
let pendingView: ImageViewState | undefined;
const cancelPendingPublish = (): void => {
    if (publishFrame !== 0) {
        cancelAnimationFrame(publishFrame);
        publishFrame = 0;
    }
    pendingView = undefined;
};
const publishView = (state: ImageViewState, immediate = false): void => {
    if (view === undefined) {
        return;
    }
    if (immediate) {
        cancelPendingPublish();
        emit(`update:view`, state);
        return;
    }
    pendingView = state;
    if (publishFrame === 0) {
        publishFrame = requestAnimationFrame(() => {
            publishFrame = 0;
            const next = pendingView;
            pendingView = undefined;
            if (next !== undefined) {
                emit(`update:view`, next);
            }
        });
    }
};

// The single writer of the view: clamps scale and keeps the image reachable, centred where it's smaller
// than the pane, flush to the edges where it's bigger. `publish=false` for the pane's own moves (fit, resize).
const place = (nextScale: number, x: number, y: number, publish = true): void => {
    const size = natural.value;
    if (size === undefined) {
        return;
    }
    const value = clampScale(nextScale);
    const w = size.w * value;
    const h = size.h * value;
    const nextX = w <= box.value.w ? (box.value.w - w) / 2 : Math.min(0, Math.max(box.value.w - w, x));
    const nextY = h <= box.value.h ? (box.value.h - h) / 2 : Math.min(0, Math.max(box.value.h - h, y));
    const moved = value !== scale.value || nextX !== offset.value.x || nextY !== offset.value.y;
    scale.value = value;
    offset.value = { x: nextX, y: nextY };
    if (!publish) {
        return;
    }
    // A no-op drag or arrow on a fitted picture must not break fit mode or push `{ fit: false }` to a sibling diff pane;
    // a pan that actually moved a 2%-clamped fit leaves fit mode so the next resize doesn't discard the pan.
    if (!moved && fitted.value) {
        return;
    }
    if (moved && fitted.value) {
        fitted.value = false;
    }
    publishView({ fit: false, scale: value, x: nextX, y: nextY });
};

// Fitting publishes as `fit: true`, not the computed scale: a sibling with a differently sized image has
// its own whole-picture scale.
const fit = (publish = true): void => {
    place(fitScale.value, 0, 0, false);
    fitted.value = true;
    if (publish && view !== undefined && !view.fit) {
        publishView({ fit: true }, true);
    }
};

// Zooms keeping the image point under (clientX, clientY) pinned, which is what makes it feel like a magnifier.
const zoomAround = (nextScale: number, clientX: number, clientY: number): void => {
    const rect = viewport.value?.getBoundingClientRect();
    if (rect === undefined) {
        return;
    }
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const factor = clampScale(nextScale) / scale.value;
    fitted.value = false;
    place(clampScale(nextScale), px - (px - offset.value.x) * factor, py - (py - offset.value.y) * factor);
};

// Controls and keyboard zoom about the pane's centre; there's no pointer position to pin to.
const zoomCentre = (nextScale: number): void => {
    const rect = viewport.value?.getBoundingClientRect();
    if (rect !== undefined) {
        zoomAround(nextScale, rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
};
const nextStop = (direction: 1 | -1): number | undefined =>
    (direction === 1 ? STOPS : STOPS.toReversed()).find((stop) => (direction === 1 ? stop > scale.value + 0.001 : stop < scale.value - 0.001));
const step = (direction: 1 | -1): void => {
    const stop = nextStop(direction);
    if (stop !== undefined) {
        zoomCentre(stop);
    }
};

const pixels = (delta: number, mode: number, page: number): number => (mode === 0 ? delta : mode === 1 ? delta * LINE_HEIGHT : delta * page);

const onWheel = (event: WheelEvent): void => {
    if (natural.value === undefined) {
        return;
    }
    const dy = pixels(event.deltaY, event.deltaMode, box.value.h);
    // Ctrl/⌘ (or a trackpad pinch) means zoom; prevented, or the browser would scale the whole app instead.
    if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAround(scale.value * Math.exp(-dy * WHEEL_ZOOM), event.clientX, event.clientY);
        return;
    }
    // Nothing off-screen: leave the wheel to whatever scroller this pane sits in (e.g. a stacked binary diff).
    if (!pannable.value) {
        return;
    }
    event.preventDefault();
    const dx = pixels(event.deltaX, event.deltaMode, box.value.w);
    // Shift+wheel is the horizontal axis, for a mouse with only a vertical wheel.
    place(scale.value, offset.value.x - (event.shiftKey ? dy : dx), offset.value.y - (event.shiftKey ? 0 : dy));
};

// Live pointers, so one finger pans and two pinch; kept as a map since pointer ids aren't indices.
const pointers = new Map<number, { x: number; y: number }>();
let pinchSpan: number | undefined;

// The finger's last moves, for the flick it may end in; and the picture still moving after one.
let trail: { x: number; y: number; at: number }[] = [];
let thrown = 0;
const stopThrow = (): void => cancelAnimationFrame(thrown);
const letFly = (): void => {
    const at = throwFrom(trail, performance.now());
    trail = [];
    if (at === undefined || !pannable.value) {
        return;
    }
    const from = { ...offset.value };
    const began = performance.now();
    const move = (now: number): void => {
        const { x, y, done } = at(now - began);
        place(scale.value, from.x + x, from.y + y);
        if (!done) {
            thrown = requestAnimationFrame(move);
        }
    };
    thrown = requestAnimationFrame(move);
};

const onPointerDown = (event: PointerEvent): void => {
    if (natural.value === undefined || event.button !== 0) {
        return;
    }
    // Cancels the native image-drag and text-selection drag; this gesture is a pan now. Focus is taken
    // explicitly, since preventDefault would otherwise block it.
    event.preventDefault();
    stopThrow();
    trail = [];
    viewport.value?.focus();
    viewport.value?.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging.value = true;
};

const onPointerMove = (event: PointerEvent): void => {
    const previous = pointers.get(event.pointerId);
    if (previous === undefined) {
        return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const [a, b] = [...pointers.values()];
    if (a !== undefined && b !== undefined) {
        const span = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchSpan !== undefined && pinchSpan > 0) {
            // Anchoring on the live midpoint makes the pinch pan as it zooms, matching what fingers expect.
            zoomAround(scale.value * (span / pinchSpan), (a.x + b.x) / 2, (a.y + b.y) / 2);
        }
        pinchSpan = span;
        trail = [];
        return;
    }
    if (event.pointerType === `touch`) {
        trail.push({ x: event.clientX, y: event.clientY, at: performance.now() });
    }
    place(scale.value, offset.value.x + event.clientX - previous.x, offset.value.y + event.clientY - previous.y);
};

const onPointerUp = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    // Forget the pinch span regardless of which finger lifted, so the one left behind resumes panning rather than
    // jumping.
    pinchSpan = undefined;
    dragging.value = pointers.size > 0;
    if (!dragging.value && event.type === `pointerup`) {
        letFly();
    }
};

// Flips between the whole picture and a close look: fit to 1:1 (or 2× if fit is already 1:1, for a small
// image), and back to fit from anywhere else.
// A finger's close look is a step in from what is on screen: 1:1 of a camera's photo is eight screens wide.
const TAP_ZOOM = 2.5;
// A tall picture read part of the way down has moved but not zoomed, so a finger's double tap there still steps in.
const onDoubleClick = (event: MouseEvent): void => {
    const resting = fitted.value || (coarse.value && Math.abs(scale.value - fitScale.value) < 0.001);
    if (!resting) {
        fit();
        return;
    }
    if (coarse.value) {
        zoomAround(scale.value * TAP_ZOOM, event.clientX, event.clientY);
        return;
    }
    zoomAround(fitScale.value < 1 ? 1 : 2, event.clientX, event.clientY);
};

const onKeyDown = (event: KeyboardEvent): void => {
    // Never hijack browser or OS modifier shortcuts (Ctrl+1 tab switch, Alt+Arrow navigation, Cmd+± page zoom).
    if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
    }
    if (event.key.startsWith(`Arrow`)) {
        event.preventDefault();
        const nudge = event.shiftKey ? 200 : 60;
        const dx = event.key === `ArrowLeft` ? nudge : event.key === `ArrowRight` ? -nudge : 0;
        const dy = event.key === `ArrowUp` ? nudge : event.key === `ArrowDown` ? -nudge : 0;
        place(scale.value, offset.value.x + dx, offset.value.y + dy);
        return;
    }
    switch (event.key) {
        case `+`:
        case `=`:
            step(1);
            break;
        case `-`:
        case `_`:
            step(-1);
            break;
        case `0`:
            if (!fitted.value) {
                fit();
            }
            break;
        case `1`:
            if (!atNatural.value) {
                zoomCentre(1);
            }
            break;
        default:
            return;
    }
    event.preventDefault();
};

// A picture that lands while a bound sibling is already zoomed joins it there rather than resetting: a
// late-arriving diff side must not undo where the reviewer already looked.
const onLoad = (event: Event): void => {
    const image = event.target as HTMLImageElement;
    natural.value = { w: image.naturalWidth, h: image.naturalHeight };
    if (view === undefined || view.fit) {
        fit(false);
        return;
    }
    fitted.value = false;
    place(view.scale, view.x, view.y, false);
};

const onError = (): void => {
    natural.value = undefined;
    failed.value = true;
    emit(`error`);
};

// A new file resets the view; otherwise it would inherit the previous image's magnification.
watch(
    () => src,
    () => {
        stopThrow();
        failed.value = false;
        natural.value = undefined;
        fitted.value = true;
        scale.value = 1;
        offset.value = { x: 0, y: 0 };
    },
);

// Applies the sibling pane's move, never echoing it (see `place`), so two bound panes settle in one hop
// instead of answering each other.
watch(
    () => view,
    (next) => {
        if (next === undefined || natural.value === undefined) {
            return;
        }
        if (next.fit) {
            if (!fitted.value) {
                fit(false);
            }
            return;
        }
        if (scale.value === next.scale && offset.value.x === next.x && offset.value.y === next.y) {
            return;
        }
        fitted.value = false;
        place(next.scale, next.x, next.y, false);
    },
);

let observer: ResizeObserver | undefined;
onBeforeUnmount(() => {
    observer?.disconnect();
    cancelPendingPublish();
    stopThrow();
});
watch(viewport, (element) => {
    observer?.disconnect();
    if (element === undefined) {
        return;
    }
    observer = new ResizeObserver(() => {
        box.value = { w: element.clientWidth, h: element.clientHeight };
        // A fitted image re-fits; a zoomed one keeps its scale and is only pulled back into reach. Neither
        // publishes: a resize isn't the reviewer's doing.
        if (fitted.value) {
            fit(false);
            return;
        }
        place(scale.value, offset.value.x, offset.value.y, false);
    });
    observer.observe(element);
});

const imageStyle = computed(() => {
    const size = natural.value;
    if (size === undefined) {
        return { visibility: `hidden` as const };
    }
    return {
        width: `${size.w}px`,
        height: `${size.h}px`,
        transform: `translate3d(${offset.value.x}px, ${offset.value.y}px, 0) scale(${scale.value})`,
        // The checks under the picture, kept their size on screen whatever it is scaled to.
        "--checker": `${20 / scale.value}px`,
        // Past 2× the pixel grid itself is the point (a screenshot, an icon), so stop interpolating it away.
        imageRendering: scale.value >= 2 ? (`pixelated` as const) : (`auto` as const),
    };
});
// Hidden below 340px, so a narrow pane (e.g. half a diff) drops dimensions before the controls beside them.
const showDimensions = computed(() => natural.value !== undefined && box.value.w > 340);
</script>

<template>
    <div
        ref="viewport"
        class="group relative h-full w-full touch-none select-none overflow-hidden outline-none"
        :class="[coarse || opaque ? `` : `image-checker`, dragging ? `cursor-grabbing` : pannable ? `cursor-grab` : `cursor-default`]"
        tabindex="0"
        data-quiet-focus
        role="group"
        :aria-label="t(`ui.imageView.imagePreviewZoom`, { key: zoomKey })"
        @wheel="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @dblclick="onDoubleClick"
        @keydown="onKeyDown"
    >
        <img
            :src="src"
            alt=""
            draggable="false"
            data-print-picture
            class="absolute left-0 top-0 max-w-none origin-top-left"
            :class="{ 'image-checker': coarse && !opaque }"
            :style="imageStyle"
            @load="onLoad"
            @error="onError"
        />
        <p v-if="failed" role="status" class="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-muted">
            {{ t(`ui.imageView.cannotShow`) }}
        </p>

        <!-- Dimmed until the pointer is in the pane, so the controls never compete with the picture. A finger has the picture itself. -->
        <div v-if="natural && !coarse" class="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-2">
            <div
                class="pointer-events-auto flex items-center gap-0.5 ui-glass rounded-lg px-1 py-0.5 text-2xs text-muted opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                @pointerdown.stop
                @dblclick.stop
            >
                <span v-if="showDimensions" class="px-1.5 tabular-nums text-subtle">{{ natural.w }} × {{ natural.h }}</span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `text-sm leading-none`)"
                    :disabled="nextStop(-1) === undefined"
                    v-tooltip.top="{ title: t(`ui.imageView.zoomOut2`), keys: `−` }"
                    :aria-label="t(`ui.imageView.zoomOut2`)"
                    @mousedown.prevent
                    @click="step(-1)"
                >
                    −
                </button>
                <span class="w-10 cursor-help text-center tabular-nums text-content" v-tooltip.top="gestures"> {{ percent }}% </span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `text-sm leading-none`)"
                    :disabled="nextStop(1) === undefined"
                    v-tooltip.top="{ title: t(`ui.imageView.zoomIn2`), keys: `+` }"
                    :aria-label="t(`ui.imageView.zoomIn2`)"
                    @mousedown.prevent
                    @click="step(1)"
                >
                    +
                </button>
                <span class="mx-0.5 h-3.5 w-px bg-line"></span>
                <!-- allow(recipes): "FIT" AND "1:1" ARE WORDS in the zoom bar's row of xs glyphs: they keep the row's
                     20px height and its hover plate, and the box widens to the word. A chip or a text button would
                     put a second control shape in a five-button bar. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `w-auto px-1.5`)"
                    :disabled="fitted"
                    v-tooltip.top="{ title: t(`ui.imageView.fitToPane`), keys: `0` }"
                    @mousedown.prevent
                    @click="fit()"
                >
                    {{ t(`ui.imageView.fit`) }}
                </button>
                <!-- allow(recipes): "1:1" is a word in the zoom bar too, the same as "fit" above. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `w-auto px-1.5 tabular-nums`)"
                    :disabled="atNatural"
                    v-tooltip.top="{ title: t(`ui.imageView.actualSize`), keys: `1` }"
                    @mousedown.prevent
                    @click="zoomCentre(1)"
                >
                    1:1
                </button>
            </div>
        </div>
    </div>
</template>
