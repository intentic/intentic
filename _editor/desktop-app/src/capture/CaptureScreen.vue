<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { computed, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { type Area, between, has, LEAST, moved, type Point, same, type Size, under } from "./area";
import CaptureBar from "./CaptureBar.vue";
import CaptureCount from "./CaptureCount.vue";
import CaptureEdit from "./CaptureEdit.vue";
import CaptureLoupe from "./CaptureLoupe.vue";
import { copyColour, countsDown, leave, record, type ScreenScene, setCapture, take, takePage } from "./capture";

/* THE STILL SCREEN. A frame lands on what is under the pointer; a press takes it, a drag takes another. Whoever knows no more
   than that never needs more. The keys: Ctrl puts it into the sandbox too (its logo hangs on to the frame), the wheel goes
   to what is around it, Space moves a frame being drawn, Shift keeps it square, Enter takes what is framed, V records,
   E draws on it first, Z magnifies, Escape leaves. */

const { scene, picture } = defineProps<{ scene: ScreenScene; picture: ArrayBuffer; isClear: boolean }>();

const size: Size = scene.pixels;
/** The monitor's own size, not the window's: a window built before the key was pressed hears late how large it is. */
const room: Size = scene.size;
/** The picture's pixels to one of the screen's. A page from top to end is drawn as wide as fits, and scrolled. */
const dense = size[0] / room[0];

const canvas = useTemplateRef<HTMLCanvasElement>(`canvas`);
onMounted(() => {
    const pen = canvas.value?.getContext(`2d`, { alpha: false, willReadFrequently: true });
    pen?.putImageData(new ImageData(new Uint8ClampedArray(picture), size[0], size[1]), 0, 0);
});

const sandbox = computed(() => scene.sandboxes[0]);

/* WHERE THE POINTER IS, and what is framed. */

const at = shallowRef<Point>();
/** How far out from the smallest thing under it. */
const out = ref(0);
const from = shallowRef<Point>();
const own = shallowRef<Area>();
const held = ref({ ctrl: false, shift: false, space: false });
const isMagnified = ref(false);
const isEditing = ref(scene.again !== null);
const editFirst = ref(false);
const counting = shallowRef<Area>();
const isBusy = ref(false);

const steps = computed(() => (at.value === undefined ? [] : under(scene.targets, at.value)));
const landed = computed(() => steps.value[Math.min(out.value, steps.value.length - 1)]);
const framed = computed(() => own.value ?? landed.value);
const isDrawing = computed(() => from.value !== undefined && own.value !== undefined);

watch(landed, (now, before) => {
    // Another thing altogether: from its own smallest part again.
    if (now !== undefined && before !== undefined && !same(now, before) && at.value !== undefined && !has(before, at.value)) {
        out.value = 0;
    }
});

const goes = computed(() => (scene.also || held.value.ctrl) && sandbox.value !== undefined);

const css = (area: Area): Area => ({
    x: area.x / dense,
    y: area.y / dense,
    width: area.width / dense,
    height: area.height / dense,
});
const box = (area: Area): Record<string, string> => ({
    left: `${area.x}px`,
    top: `${area.y}px`,
    width: `${area.width}px`,
    height: `${area.height}px`,
});
const frame = computed(() => (framed.value === undefined ? undefined : css(framed.value)));
/** What is not framed is dimmed: over it, beside it and under it. */
const dimmed = computed((): Area[] => {
    const [width, height] = room;
    const f = frame.value;
    if (f === undefined) {
        return [{ x: 0, y: 0, width, height }];
    }
    return [
        { x: 0, y: 0, width, height: f.y },
        { x: 0, y: f.y, width: f.x, height: f.height },
        { x: f.x + f.width, y: f.y, width: width - f.x - f.width, height: f.height },
        { x: 0, y: f.y + f.height, width, height: height - f.y - f.height },
    ];
});

/* THE POINTER. */

const pointed = (event: PointerEvent | WheelEvent): Point => ({ x: event.clientX * dense, y: event.clientY * dense });
const reads = (event: MouseEvent | KeyboardEvent): void => {
    if (held.value.ctrl !== event.ctrlKey || held.value.shift !== event.shiftKey) {
        held.value = { ...held.value, ctrl: event.ctrlKey, shift: event.shiftKey };
    }
};

const down = (event: PointerEvent): void => {
    if (event.button === 2) {
        void leave();
        return;
    }
    if (event.button !== 0) {
        return;
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    from.value = pointed(event);
    at.value = from.value;
};
const move = (event: PointerEvent): void => {
    reads(event);
    const now = pointed(event);
    const [start, before] = [from.value, at.value];
    at.value = now;
    if (start === undefined || before === undefined) {
        return;
    }
    if (held.value.space && own.value !== undefined) {
        const by = { x: now.x - before.x, y: now.y - before.y };
        own.value = moved(own.value, by, size);
        from.value = { x: start.x + by.x, y: start.y + by.y };
        return;
    }
    const far = Math.max(Math.abs(now.x - start.x), Math.abs(now.y - start.y));
    if (own.value !== undefined || far >= LEAST * dense) {
        own.value = between(start, now, size, held.value.shift);
    }
};
const up = (event: PointerEvent): void => {
    if (from.value === undefined) {
        return;
    }
    // Where it is let go counts: the last few moves of a quick hand may not have been told.
    move(event);
    from.value = undefined;
    void takes();
};
const wheel = (event: WheelEvent): void => {
    const last = steps.value.length - 1;
    out.value = Math.min(Math.max(Math.min(out.value, last) + (event.deltaY < 0 ? 1 : -1), 0), Math.max(last, 0));
};

/* TAKEN. */

const takes = async (): Promise<void> => {
    const area = framed.value;
    if (area === undefined || area.width < 1 || area.height < 1 || isBusy.value) {
        own.value = undefined;
        return;
    }
    if (scene.video) {
        counting.value = area;
        await countsDown();
        return;
    }
    if (editFirst.value) {
        own.value = area;
        isEditing.value = true;
        return;
    }
    await leaving(() => take(area, goes.value));
};
const whole = (): Promise<void> => leaving(() => takePage(goes.value));
const leaving = async (work: () => Promise<void>): Promise<void> => {
    isBusy.value = true;
    try {
        await work();
    } catch (error) {
        console.error(`[capture]`, error);
        isBusy.value = false;
        own.value = undefined;
    }
};
const counted = (): void => {
    if (counting.value !== undefined) {
        void record(counting.value, goes.value, scene.sound).catch((error: unknown) => console.error(`[capture]`, error));
    }
};

/* THE KEYS. */

const colour = ref(``);
const isCopied = ref(false);
const copies = async (): Promise<void> => {
    await copyColour(colour.value);
    isCopied.value = true;
    setTimeout(() => (isCopied.value = false), 1200);
};
const steers: Readonly<Record<string, Point>> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
};
const pressed = (event: KeyboardEvent): void => {
    if (isEditing.value) {
        return;
    }
    reads(event);
    if (event.key === ` `) {
        held.value = { ...held.value, space: true };
        event.preventDefault();
        return;
    }
    const by = steers[event.key];
    if (by !== undefined && at.value !== undefined) {
        // A pixel at a time, from the keyboard: ten with Shift.
        const far = event.shiftKey ? 10 : 1;
        event.preventDefault();
        const now = { x: at.value.x + by.x * far, y: at.value.y + by.y * far };
        at.value = now;
        if (from.value !== undefined) {
            own.value = between(from.value, now, size);
        }
        return;
    }
    const does: Readonly<Record<string, () => void>> = {
        Escape: () => {
            // A frame being drawn is let go of first.
            if (from.value === undefined) {
                void leave();
            }
            from.value = undefined;
            own.value = undefined;
        },
        Enter: () => void takes(),
        KeyV: () => void setCapture({ video: !scene.video }),
        KeyE: () => (editFirst.value = !scene.video && !editFirst.value),
        KeyZ: () => (isMagnified.value = !isMagnified.value),
        KeyC: () => {
            if (isMagnified.value) {
                void copies();
            }
        },
    };
    const act = does[event.key] ?? does[event.code];
    if (act === undefined) {
        return;
    }
    event.preventDefault();
    // The two that end it leave before they are let go, and WebKit calls their next press, a screenshot later, a repeat.
    if (!event.repeat || event.key === `Escape` || event.key === `Enter`) {
        act();
    }
};
const released = (event: KeyboardEvent): void => {
    reads(event);
    if (event.key === ` `) {
        held.value = { ...held.value, space: false };
    }
};
onMounted(() => {
    window.addEventListener(`keydown`, pressed);
    window.addEventListener(`keyup`, released);
});
onUnmounted(() => {
    window.removeEventListener(`keydown`, pressed);
    window.removeEventListener(`keyup`, released);
});

const edited = computed((): Area => own.value ?? scene.again?.area ?? { x: 0, y: 0, width: size[0], height: size[1] });
</script>

<template>
    <main
        class="fixed top-0 left-0 overflow-hidden select-none"
        :class="{ 'overflow-y-auto': scene.whole }"
        :style="{ width: `${room[0]}px`, height: `${room[1]}px` }"
        data-test="capture-screen"
    >
        <canvas
            v-show="counting === undefined || !isClear"
            ref="canvas"
            :width="size[0]"
            :height="size[1]"
            class="block w-full"
            :class="{ 'h-full': !scene.whole }"
        />
        <CaptureEdit
            v-if="isEditing && canvas"
            :picture="canvas"
            :size="size"
            :dense="dense"
            :room="room"
            :whole="scene.whole"
            :area="edited"
            :marks="scene.again?.marks"
            :sandbox="sandbox"
            :also="scene.also"
        />
        <CaptureCount v-else-if="counting" :frame="css(counting)" :room="room" @done="counted" />
        <template v-else>
            <div
                class="absolute inset-0 touch-none"
                :class="isBusy ? `cursor-progress` : `cursor-crosshair`"
                data-test="capture-ground"
                @pointerdown="down"
                @pointermove="move"
                @pointerup="up"
                @pointerleave="at = from === undefined ? undefined : at"
                @wheel.passive="wheel"
                @contextmenu.prevent
            >
                <!-- One dim for the whole screen, open where the frame is. -->
                <div v-for="(part, nth) in dimmed" :key="nth" class="pointer-events-none absolute bg-black/45" :style="box(part)" />
                <div
                    v-if="frame"
                    class="pointer-events-none absolute ring-3 ring-black/35 outline-2 outline-link"
                    :class="{ 'capture-lands': !isDrawing, '-outline-offset-2': frame.width >= room[0] || frame.height >= room[1] }"
                    :style="box(frame)"
                    data-test="capture-frame"
                >
                    <!-- Its size, while it is being drawn: inside where the screen ends over it. -->
                    <span
                        v-if="isDrawing && framed"
                        class="absolute left-0 rounded-md bg-black/75 px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-white tabular-nums"
                        :class="frame.y < 28 ? `top-1.5 ml-1.5` : `-top-7`"
                        data-test="capture-size"
                        >{{ framed.width }} × {{ framed.height }}</span
                    >
                    <!-- Where it goes too. -->
                    <Transition name="capture-hangs">
                        <span
                            v-if="goes && sandbox"
                            class="absolute flex size-11 items-center justify-center rounded-xl bg-card p-1.5 shadow-lg outline-2 outline-link"
                            :class="[
                                frame.x + frame.width > room[0] - 24 ? `right-2` : `-right-5`,
                                frame.y + frame.height > room[1] - 24 ? `bottom-2` : `-bottom-5`,
                            ]"
                            data-test="capture-goes"
                        >
                            <SandboxLogo :image="sandbox.image" :name="sandbox.name" />
                        </span>
                    </Transition>
                </div>
            </div>
            <CaptureLoupe
                v-if="isMagnified && at && canvas"
                :picture="canvas"
                :at="at"
                :dense="dense"
                :room="room"
                :is-copied="isCopied"
                @colour="colour = $event"
            />
            <CaptureBar
                v-if="scene.here"
                :scene="scene"
                :goes="goes"
                :edit-first="editFirst"
                :magnified="isMagnified"
                :away="isDrawing || isBusy"
                @edit-first="editFirst = $event"
                @magnified="isMagnified = $event"
                @whole="whole"
            />
        </template>
    </main>
</template>

<style scoped>
/* The frame glides from one thing to the next; one that is being drawn is at the pointer. */
@media (prefers-reduced-motion: no-preference) {
    .capture-lands {
        transition:
            left 90ms ease-out,
            top 90ms ease-out,
            width 90ms ease-out,
            height 90ms ease-out;
    }
    .capture-hangs-enter-active {
        transition:
            scale 180ms cubic-bezier(0.3, 1.6, 0.5, 1),
            opacity 90ms ease-out;
    }
    .capture-hangs-leave-active {
        transition: opacity 90ms ease-in;
    }
    .capture-hangs-enter-from {
        scale: 0.4;
    }
}
.capture-hangs-enter-from,
.capture-hangs-leave-to {
    opacity: 0;
}
</style>
