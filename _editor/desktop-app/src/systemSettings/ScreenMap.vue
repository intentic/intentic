<script setup lang="ts">
import type { IntenticOsDisplayPlace, IntenticOsDisplaySpot } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import { boundsOf, crossings, type Direction, landing, mapScale, nudged, type Placed, type Spot } from "./screenMap";

// THE SCREENS AS THEY STAND, each a box with its number, to be dragged to where it really is. A box goes with the hand; the
// dashed one says where it will stand, and the lines where the pointer goes over from one screen to the next. Let go of, it
// goes there, and that is how the screens stand from then on.

/** A screen in use. */
export interface MappedScreen {
    readonly name: string;
    /** Its place in the list, from 1: what Identify shows on it. */
    readonly number: number;
    readonly label: string;
    readonly place: IntenticOsDisplayPlace;
}

const { screens } = defineProps<{ screens: readonly MappedScreen[] }>();
const emit = defineEmits<{ arrange: [spots: readonly IntenticOsDisplaySpot[]]; pick: [name: string]; identify: [] }>();

const t = useT();

const HEIGHT = 224;
const MARGIN = 16;
/** How far a hand moves before a press is a drag, in pixels. */
const SLACK = 4;

const canvas = useTemplateRef<HTMLDivElement>(`canvas`);
const width = ref(0);
let observer: ResizeObserver | undefined;
onMounted(() => {
    // At once, so the boxes are drawn where they are and do not fly there.
    width.value = canvas.value?.getBoundingClientRect().width || 560;
    if (canvas.value !== null && typeof ResizeObserver !== `undefined`) {
        observer = new ResizeObserver(([entry]) => {
            width.value = entry?.contentRect.width || width.value;
        });
        observer.observe(canvas.value);
    }
});
onUnmounted(() => observer?.disconnect());

const placed = computed<readonly Placed[]>(() => screens.map((screen) => ({ name: screen.name, ...screen.place })));
const scale = computed(() => mapScale(placed.value, { width: width.value - 2 * MARGIN, height: HEIGHT - 2 * MARGIN }));
/** Where the point 0, 0 is on the map: the screens stand in its middle. */
const origin = computed<Spot>(() => {
    const all = boundsOf(placed.value);
    return {
        x: width.value / 2 - (all.x + all.width / 2) * scale.value,
        y: HEIGHT / 2 - (all.y + all.height / 2) * scale.value,
    };
});

/** The screen in hand, and how far it was taken, in pixels. */
const held = ref<{ readonly name: string; readonly from: Spot; readonly by: Spot; readonly drags: boolean }>();
const taken = computed<Placed | undefined>(() => {
    const hand = held.value;
    const screen = hand?.drags === true ? placed.value.find((each) => each.name === hand.name) : undefined;
    return hand === undefined || screen === undefined
        ? undefined
        : { ...screen, x: screen.x + hand.by.x / scale.value, y: screen.y + hand.by.y / scale.value };
});
const others = (name: string): readonly Placed[] => placed.value.filter((each) => each.name !== name);
/** Where the one in hand will stand. */
const lands = computed<Placed | undefined>(() => (taken.value === undefined ? undefined : { ...taken.value, ...landing(taken.value, others(taken.value.name)) }));
const ways = computed(() => crossings(placed.value.map((each) => (each.name === lands.value?.name ? lands.value : each))));

const puts = (name: string, spot: Spot): void => {
    const was = placed.value.find((each) => each.name === name);
    if (was !== undefined && (was.x !== spot.x || was.y !== spot.y)) {
        emit(
            `arrange`,
            placed.value.map((each) => ({ output: each.name, x: each.name === name ? spot.x : each.x, y: each.name === name ? spot.y : each.y })),
        );
    }
};

const takes = (event: PointerEvent, name: string): void => {
    if (event.button !== 0 || held.value !== undefined || !(event.currentTarget instanceof HTMLElement)) {
        return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragged = false;
    held.value = { name, from: { x: event.clientX, y: event.clientY }, by: { x: 0, y: 0 }, drags: false };
};
const moves = (event: PointerEvent): void => {
    const hand = held.value;
    if (hand === undefined) {
        return;
    }
    const by = { x: event.clientX - hand.from.x, y: event.clientY - hand.from.y };
    held.value = { ...hand, by, drags: hand.drags || Math.hypot(by.x, by.y) > SLACK };
};
/** A press that was a drag ends in a click as well, which means nothing then. */
let dragged = false;
const lets = (): void => {
    dragged ||= held.value?.drags === true;
    held.value = undefined;
};
const drops = (): void => {
    const spot = lands.value;
    lets();
    if (spot !== undefined) {
        puts(spot.name, spot);
    }
};
const clicks = (name: string): void => {
    if (!dragged) {
        emit(`pick`, name);
    }
    dragged = false;
};

const ARROWS: Readonly<Record<string, Direction>> = { ArrowLeft: `left`, ArrowRight: `right`, ArrowUp: `up`, ArrowDown: `down` };
const types = (event: KeyboardEvent, name: string): void => {
    if (event.key === `Escape` && held.value !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        lets();
        return;
    }
    const direction = ARROWS[event.key];
    const screen = placed.value.find((each) => each.name === name);
    if (direction === undefined || screen === undefined || held.value !== undefined) {
        return;
    }
    event.preventDefault();
    puts(name, nudged(screen, others(name), direction));
};

const boxed = (place: IntenticOsDisplayPlace): Record<string, string> => ({
    translate: `${origin.value.x + place.x * scale.value}px ${origin.value.y + place.y * scale.value}px`,
    width: `${place.width * scale.value}px`,
    height: `${place.height * scale.value}px`,
});
/** Whether a box has room for a name under its number. */
const named = (place: IntenticOsDisplayPlace): boolean => place.width * scale.value > 88 && place.height * scale.value > 64;
/** A way over is a line on the edge, which has no width of its own. */
const lined = (way: IntenticOsDisplayPlace): Record<string, string> => {
    const x = origin.value.x + way.x * scale.value;
    const y = origin.value.y + way.y * scale.value;
    return way.width === 0
        ? { translate: `${x - 1.5}px ${y + 6}px`, width: `3px`, height: `${Math.max(0, way.height * scale.value - 12)}px` }
        : { translate: `${x + 6}px ${y - 1.5}px`, width: `${Math.max(0, way.width * scale.value - 12)}px`, height: `3px` };
};
</script>

<template>
    <section class="flex flex-col gap-2">
        <div ref="canvas" class="relative overflow-hidden rounded-xl bg-card select-none" :style="{ height: `${HEIGHT}px` }">
            <template v-if="width > 0">
                <div v-if="lands" class="absolute top-0 left-0 p-0.5" :style="boxed(lands)">
                    <div class="size-full rounded-md border border-dashed border-line-strong" />
                </div>
                <button
                    v-for="screen in screens"
                    :key="screen.name"
                    type="button"
                    class="group absolute top-0 left-0 touch-none rounded-lg p-0.5"
                    :class="
                        taken?.name === screen.name
                            ? `z-10 cursor-grabbing`
                            : `cursor-grab transition-[translate,width,height] duration-(--motion-base) ease-smooth`
                    "
                    :style="boxed(taken?.name === screen.name ? taken : screen.place)"
                    :aria-label="t(`desktop.os.display.move`, { name: t(`desktop.os.display.numberedName`, { number: screen.number, name: screen.label }) })"
                    @pointerdown="takes($event, screen.name)"
                    @pointermove="moves"
                    @pointerup="drops"
                    @pointercancel="lets"
                    @click="clicks(screen.name)"
                    @keydown="types($event, screen.name)"
                >
                    <span
                        class="flex size-full flex-col items-center justify-center gap-0.5 rounded-md border border-line-strong bg-canvas px-2 group-hover:border-accent"
                        :class="taken?.name === screen.name && `border-accent opacity-90 shadow-lg`"
                    >
                        <span class="text-xl font-semibold tabular-nums">{{ screen.number }}</span>
                        <span v-if="named(screen.place)" class="max-w-full truncate text-2xs text-muted">{{ screen.label }}</span>
                    </span>
                </button>
                <div
                    v-for="way in ways"
                    :key="`${way.between} ${way.width === 0}`"
                    class="pointer-events-none absolute top-0 left-0 z-20 rounded-full bg-accent"
                    :class="taken === undefined && `transition-[translate,width,height] duration-(--motion-base) ease-smooth`"
                    :style="lined(way)"
                />
            </template>
        </div>
        <div class="flex items-center gap-3 pl-1">
            <p class="min-w-0 flex-1 text-xs text-muted">{{ t(`desktop.os.display.arrange`) }}</p>
            <Button size="small" tier="quiet" :label="t(`desktop.os.display.identify`)" @click="emit(`identify`)" />
        </div>
    </section>
</template>
