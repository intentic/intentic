<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, useTemplateRef, watch } from "vue";
import type { Point, Size } from "./area";
import { PLATE } from "./plate";

/* THE PIXELS UNDER THE POINTER, eight times their size, and the colour of the one it is on, which C copies. */

const { picture, at, dense, room } = defineProps<{ picture: HTMLCanvasElement; at: Point; dense: number; room: Size; isCopied: boolean }>();
const emit = defineEmits<{ colour: [colour: string] }>();

const t = useT();
const ACROSS = 17;
const SIDE = 136;
const PIXEL = SIDE / ACROSS;
const APART = 22;

const glass = useTemplateRef<HTMLCanvasElement>(`glass`);
const look = (): void => {
    const pen = glass.value?.getContext(`2d`);
    if (pen === null || pen === undefined) {
        return;
    }
    const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
    const half = (ACROSS - 1) / 2;
    pen.imageSmoothingEnabled = false;
    pen.fillStyle = `#000`;
    pen.fillRect(0, 0, ACROSS, ACROSS);
    pen.drawImage(picture, x - half, y - half, ACROSS, ACROSS, 0, 0, ACROSS, ACROSS);
    const [red, green, blue] = pen.getImageData(half, half, 1, 1).data;
    emit(`colour`, `#${[red, green, blue].map((part) => (part ?? 0).toString(16).padStart(2, `0`)).join(``)}`);
};
onMounted(look);
watch(() => at, look);

const colour = computed(() => {
    const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
    const [red, green, blue] = picture.getContext(`2d`)?.getImageData(x, y, 1, 1).data ?? [];
    return `#${[red, green, blue].map((part) => (part ?? 0).toString(16).padStart(2, `0`)).join(``)}`;
});

/** Beside the pointer, on whichever side there is room. */
const spot = computed(() => {
    const [x, y] = [at.x / dense, at.y / dense];
    const [wide, high] = [SIDE + 2, SIDE + 34];
    return {
        left: `${x + APART + wide > room[0] ? x - APART - wide : x + APART}px`,
        top: `${y + APART + high > room[1] ? y - APART - high : y + APART}px`,
    };
});
</script>

<template>
    <div class="pointer-events-none absolute overflow-hidden rounded-xl" :class="PLATE" :style="spot" data-test="capture-loupe">
        <div class="relative" :style="{ width: `${SIDE}px`, height: `${SIDE}px` }">
            <canvas ref="glass" :width="ACROSS" :height="ACROSS" class="block size-full [image-rendering:pixelated]" />
            <!-- The pixel it is on. -->
            <span
                class="absolute outline-1 outline-white ring-2 ring-black/60"
                :style="{ left: `${(SIDE - PIXEL) / 2}px`, top: `${(SIDE - PIXEL) / 2}px`, width: `${PIXEL}px`, height: `${PIXEL}px` }"
            />
        </div>
        <div class="flex h-8 items-center gap-2 px-2 text-2xs">
            <span class="size-3.5 rounded-sm border border-line" :style="{ background: colour }" />
            <span class="flex-1 font-mono">{{ colour }}</span>
            <Icon v-if="isCopied" name="check" class="text-success" :aria-label="t(`desktop.capture.copied`)" />
            <kbd v-else class="rounded border border-line bg-overlay px-1 py-px font-mono text-3xs leading-none text-muted">C</kbd>
        </div>
    </div>
</template>
