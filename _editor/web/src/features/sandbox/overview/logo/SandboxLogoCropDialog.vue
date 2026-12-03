<script setup lang="ts">
import { Button, Modal, ui } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
    clampView,
    type CropView,
    encodeView,
    fillView,
    fitRect,
    panBy,
    type Picture,
    placement,
    type Rect,
    sameView,
    trimmedRect,
    wholeView,
    zoomAt,
    zoomLimits,
} from "./logoCrop";

// Mounted for one picked picture. It opens framed on the picture's content, its empty margin trimmed (logoCrop.ts),
// which is the framing the owner wanted nine times in ten; the picture can then be dragged, zoomed with the wheel, a
// pinch, the slider or the keyboard, or put back whole. The previews are the sizes the logo is really drawn at, so a
// mark too small to read on the rail shows here before it is saved. Only Save writes.
const { picture, name, write } = defineProps<{
    picture: Picture;
    name: string;
    write: (image: string) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const t = useT();

// The view is kept in a fixed frame of FRAME logical pixels; the stage draws it at whatever width it is given, with the
// frame inset by a tenth on each side so the picture beyond it shows dimmed.
const FRAME = 256;
const INSET = 0.1;
const PREVIEWS = [48, 32, 20] as const;

const size = { width: picture.width, height: picture.height };
// A browser that will not read the pixels back (no 2d canvas) opens on the whole picture instead.
const trimmed = ((): Rect | undefined => {
    try {
        return trimmedRect(picture);
    } catch (cause) {
        console.warn(`[logo] could not read the picture's pixels to trim its margin:`, cause);
        return undefined;
    }
})();
const presets = computed(() => ({
    trim: trimmed === undefined ? undefined : fitRect(trimmed, FRAME),
    whole: wholeView(size, FRAME),
    fill: fillView(size, FRAME),
}));
const view = ref<CropView>(presets.value.trim ?? presets.value.whole);
const set = (next: CropView): void => {
    view.value = clampView(next, size, FRAME);
};
const limits = zoomLimits(size, FRAME);

// The stage's measured width, and what one screen pixel on it is in frame pixels.
const stage = ref<HTMLDivElement | null>(null);
const stageWidth = ref(320);
const frameBox = computed(() => stageWidth.value * (1 - 2 * INSET));
const perPixel = computed(() => FRAME / frameBox.value);
let observer: ResizeObserver | undefined;
onMounted(() => {
    if (stage.value === null) {
        return;
    }
    stageWidth.value = stage.value.clientWidth || stageWidth.value;
    observer = new ResizeObserver(([entry]) => {
        if (entry !== undefined && entry.contentRect.width > 0) {
            stageWidth.value = entry.contentRect.width;
        }
    });
    observer.observe(stage.value);
});
onBeforeUnmount(() => observer?.disconnect());

const boxStyle = (rect: Rect, offset = 0) => ({
    left: `${rect.x + offset}px`,
    top: `${rect.y + offset}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
});
const stagePicture = computed(() => boxStyle(placement(view.value, size, FRAME, frameBox.value), stageWidth.value * INSET));
const previewPicture = (box: number) => boxStyle(placement(view.value, size, FRAME, box));

// Pointer position relative to the frame's centre, in frame pixels: what zoomAt keeps still.
const fromCentre = (clientX: number, clientY: number): [number, number] => {
    const rect = stage.value?.getBoundingClientRect();
    if (rect === undefined) {
        return [0, 0];
    }
    return [(clientX - rect.left - rect.width / 2) * perPixel.value, (clientY - rect.top - rect.height / 2) * perPixel.value];
};

// One pointer drags; two pinch, zooming about their midpoint and following it.
const pointers = new Map<number, { x: number; y: number }>();
const dragging = ref(false);
const spread = () => {
    const [a, b] = [...pointers.values()];
    if (a === undefined || b === undefined) {
        return { x: a?.x ?? 0, y: a?.y ?? 0, distance: 0 };
    }
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
};
const press = (event: PointerEvent): void => {
    if (event.pointerType === `mouse` && event.button !== 0) {
        return;
    }
    stage.value?.setPointerCapture?.(event.pointerId);
    stage.value?.focus({ preventScroll: true });
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragging.value = true;
};
const move = (event: PointerEvent): void => {
    if (!pointers.has(event.pointerId)) {
        return;
    }
    const before = spread();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = spread();
    let next = panBy(view.value, (after.x - before.x) * perPixel.value, (after.y - before.y) * perPixel.value);
    if (pointers.size >= 2 && before.distance > 0) {
        const [px, py] = fromCentre(after.x, after.y);
        next = zoomAt(next, next.scale * (after.distance / before.distance), px, py);
    }
    set(next);
};
const release = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    dragging.value = pointers.size > 0;
};

const zoomBy = (factor: number, px = 0, py = 0): void => {
    const scale = Math.min(limits.max, Math.max(limits.min, view.value.scale * factor));
    set(zoomAt(view.value, scale, px, py));
};
const wheel = (event: WheelEvent): void => {
    // A trackpad pinch arrives as a wheel with ctrlKey and small deltas; a mouse wheel as larger ones. Both zoom.
    const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const [px, py] = fromCentre(event.clientX, event.clientY);
    zoomBy(Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.0015)), px, py);
};
const key = (event: KeyboardEvent): void => {
    const step = (event.shiftKey ? 16 : 2) * perPixel.value;
    const moves = new Map<string, [number, number]>([
        [`ArrowLeft`, [-step, 0]],
        [`ArrowRight`, [step, 0]],
        [`ArrowUp`, [0, -step]],
        [`ArrowDown`, [0, step]],
    ]);
    const by = moves.get(event.key);
    if (by !== undefined) {
        set(panBy(view.value, by[0], by[1]));
    } else if (event.key === `+` || event.key === `=`) {
        zoomBy(1.1);
    } else if (event.key === `-` || event.key === `_`) {
        zoomBy(1 / 1.1);
    } else if (event.key === `0`) {
        set(presets.value.trim ?? presets.value.whole);
    } else {
        return;
    }
    event.preventDefault();
};

// The slider runs on a log scale, so each step of it is the same proportion of zoom at both ends.
const SLIDER = 1000;
const zoomPosition = computed(() => Math.round((Math.log(view.value.scale / limits.min) / Math.log(limits.max / limits.min)) * SLIDER));
const slide = (event: Event): void => {
    // SAFETY: bound only on the zoom slider's own <input type="range">.
    const position = Number((event.target as HTMLInputElement).value) / SLIDER;
    set(zoomAt(view.value, limits.min * (limits.max / limits.min) ** position));
};
const zoomFill = computed(() => `${(zoomPosition.value / SLIDER) * 100}%`);

const choices = computed(() =>
    [
        { key: `trim`, label: t(`sandbox.logoCrop.trim`), view: presets.value.trim },
        { key: `whole`, label: t(`sandbox.logoCrop.whole`), view: presets.value.whole },
        { key: `fill`, label: t(`sandbox.logoCrop.fill`), view: presets.value.fill },
    ].filter((choice): choice is { key: string; label: string; view: CropView } => choice.view !== undefined),
);

const saving = ref(false);
const error = ref<string>();
const save = async (): Promise<void> => {
    if (saving.value) {
        return;
    }
    saving.value = true;
    error.value = undefined;
    try {
        await write(encodeView(picture.image, size, view.value, FRAME));
        emit(`close`);
    } catch (cause) {
        error.value = messageOr(cause, t(`sandbox.sandboxOverview.couldntSaveLogo`));
    } finally {
        saving.value = false;
    }
};
</script>

<template>
    <Modal :open="true" size="sm" :header="t(`sandbox.logoCrop.title`)" :dismissable="!saving" @update:open="!$event && emit(`close`)">
        <div class="flex flex-col gap-4">
            <!-- allow(recipes): THE CROPPER'S STAGE is a direct-manipulation surface, not a control the recipes draw: the
                 picture under a square frame, the part outside it dimmed by the frame's own shadow. -->
            <div
                ref="stage"
                data-crop-stage
                tabindex="0"
                role="group"
                :aria-label="t(`sandbox.logoCrop.stage`)"
                :aria-roledescription="t(`sandbox.logoCrop.stageRole`)"
                class="relative mx-auto aspect-square w-full max-w-80 touch-none select-none overflow-hidden rounded-lg bg-canvas outline-none focus-visible:ring-2 focus-visible:ring-accent"
                :class="dragging ? `cursor-grabbing` : `cursor-grab`"
                @pointerdown="press"
                @pointermove="move"
                @pointerup="release"
                @pointercancel="release"
                @wheel.prevent="wheel"
                @keydown="key"
            >
                <img :src="picture.url" alt="" draggable="false" class="pointer-events-none absolute max-w-none" :style="stagePicture" />
                <div
                    class="pointer-events-none absolute rounded-sm shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] ring-1 ring-white/80"
                    :style="{ inset: `${INSET * 100}%` }"
                    aria-hidden="true"
                />
            </div>

            <div class="flex items-center gap-3">
                <Icon name="image" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
                <input
                    type="range"
                    class="ui-range w-full"
                    :style="{ '--ui-range-fill': zoomFill }"
                    :aria-label="t(`sandbox.logoCrop.zoom`)"
                    min="0"
                    :max="SLIDER"
                    step="1"
                    :value="zoomPosition"
                    :disabled="saving"
                    @input="slide"
                />
                <Icon name="image" class="shrink-0 text-base text-subtle" aria-hidden="true" />
            </div>

            <div class="flex flex-wrap justify-center gap-1.5">
                <button
                    v-for="choice in choices"
                    :key="choice.key"
                    type="button"
                    :class="ui.chip({ on: sameView(view, choice.view), size: `sm` })"
                    :aria-pressed="sameView(view, choice.view)"
                    :disabled="saving"
                    @click="set(choice.view)"
                >
                    {{ choice.label }}
                </button>
            </div>

            <div class="flex items-end justify-center gap-4 border-t border-line pt-4" role="img" :aria-label="t(`sandbox.logoCrop.preview`)">
                <span
                    v-for="box in PREVIEWS"
                    :key="box"
                    data-crop-preview
                    class="relative shrink-0 overflow-hidden"
                    :style="{ width: `${box}px`, height: `${box}px` }"
                >
                    <img :src="picture.url" alt="" draggable="false" class="absolute max-w-none" :style="previewPicture(box)" />
                </span>
                <span class="min-w-0 max-w-40 truncate self-center text-sm text-muted">{{ name }}</span>
            </div>
            <p v-if="error" role="alert" class="text-sm text-danger">{{ error }}</p>
        </div>
        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" :disabled="saving" @click="emit(`close`)" />
            <Button tier="accent" :label="t(`ui.action.save`)" :loading="saving" @click="save" />
        </template>
    </Modal>
</template>
