<script setup lang="ts">
import { afterResize } from "@intentic/ui";
import { lessMotion, useSeen } from "@intentic/ui/motion";
import { type CSSProperties, computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { BOARD_COVER } from "./boardCoverKey";
import { type Box, lightFor, lightOn } from "./lightFor";
import { lastLight, type Light, lightStyle } from "./lastLight";

// The lit copy of the Sunset skin's picture over the one at rest (sunset.css `.board-light`), let through where
// lightFor.ts finds room for it. It never slides: a light that has to move goes down where it is and comes up where it
// is going, since a glow crossing the picture pulls the eye off what stands on it. Opacity alone moves, on the compositor,
// and only when those places have changed. A picture is lit by the time it is first seen: coming up over the first two
// seconds, the ground behind it was still changing long after what stands on it stood.

const {
    plates,
    lane,
    attribute,
    remember = true,
    part = false,
    within,
} = defineProps<{
    /** What hides the picture. */
    plates: string;
    /** A scrolling lane a plate is cut to. Absent: a plate's own box. */
    lane?: string;
    /** An attribute whose change moves what hides the picture. */
    attribute?: string;
    /** This is the light a later ground stands in. The board's is; a room's is its own. */
    remember?: boolean;
    /** The picture is a piece of a larger one, so the lit copy scrolls with the piece rather than the window. */
    part?: boolean;
    /** What the plates stand in, where that is not the picture the light is drawn on. */
    within?: string;
}>();

// What arrives, folds and slides for a moment before it stands where it will.
const SETTLE_MS = 600;
// As long as sunset.css takes to put the light out.
const DOWN_MS = 1_800;

const el = ref<HTMLElement>();
const light = ref<Light>();
// How far the plates' window sits into the picture, where the picture is the larger of the two.
const shift = ref({ x: 0, y: 0 });
const down = ref(false);
const covered = inject(BOARD_COVER, () => ref(false), true);
const { isUnseen } = useSeen();
// Lit under the cover, at once.
const atOnce = ref(true);

const style = computed<CSSProperties>(() => {
    const now = light.value;
    if (now === undefined) {
        return { opacity: 0 };
    }
    const drawn: CSSProperties = { ...lightStyle(lightOn(now, shift.value)), transition: atOnce.value ? `none` : undefined };
    if (down.value) {
        drawn.opacity = 0;
    }
    return drawn;
});

// Stacked, the lanes scroll with the page and have no box (laneBox.ts draws it as `contents`): nothing to cut to.
const cut = (plate: Box, laneBox: Box | undefined): Box =>
    laneBox === undefined || laneBox.bottom === laneBox.top ? plate : { left: plate.left, right: plate.right, top: Math.max(plate.top, laneBox.top), bottom: Math.min(plate.bottom, laneBox.bottom) };

const platesOn = (root: ParentNode): Box[] => {
    if (lane === undefined) {
        return [...root.querySelectorAll(plates)].map((plate) => plate.getBoundingClientRect());
    }
    const lanes = new Map([...root.querySelectorAll(lane)].map((box) => [box, box.getBoundingClientRect()] as const));
    return [...root.querySelectorAll(plates)].map((plate) => {
        const holding = plate.closest(lane);
        return cut(plate.getBoundingClientRect(), holding === null ? undefined : lanes.get(holding));
    });
};

watch(light, (now) => {
    if (remember) {
        lastLight.value = now;
    }
});

let moving: ReturnType<typeof setTimeout> | undefined;
const read = (): void => {
    const picture = el.value?.parentElement ?? undefined;
    const held = picture === undefined ? undefined : within === undefined ? picture : picture.closest(within);
    if (picture === undefined || held === null || held === undefined || moving !== undefined) {
        return;
    }
    const field = picture.getBoundingClientRect();
    const box = held.getBoundingClientRect();
    shift.value = { x: box.left - field.left, y: box.top - field.top };
    const next = lightFor(box, platesOn(held), { width: globalThis.innerWidth, height: globalThis.innerHeight }, light.value);
    const moves = next !== undefined && light.value !== undefined && (next.x !== light.value.x || next.reach !== light.value.reach);
    if (atOnce.value || !moves || lessMotion() || light.value?.strength === 0) {
        light.value = next;
        return;
    }
    down.value = true;
    moving = setTimeout(() => {
        moving = undefined;
        light.value = next;
        down.value = false;
        look();
    }, DOWN_MS);
};

let settling: ReturnType<typeof setTimeout> | undefined;
let waiting = (): void => {};
const look = (): void => {
    if (covered.value) {
        return;
    }
    // On a screen still made ready behind the one being left (the kit's motion/scene.ts) nobody has seen a light yet, and what
    // stands on it is still arriving: lit anew for each, it is where it belongs by the time it is seen. Left to settle, the first
    // visit to a board had its evening go out and come up again beside where it was, seconds after the cards stood.
    if (isUnseen()) {
        clearTimeout(settling);
        settling = undefined;
        atOnce.value = true;
        read();
    }
    settling ??= setTimeout(() => {
        atOnce.value = false;
        settling = undefined;
        waiting = afterResize(read);
    }, SETTLE_MS);
};

// The frame the cover starts to lift in, with everything where it will stay.
watch(
    covered,
    (now) => {
        atOnce.value = true;
        if (!now) {
            read();
        }
    },
    { flush: `post` },
);

const resized = new ResizeObserver(look);
const changed = new MutationObserver(look);
let listened: Element | undefined;
onMounted(() => {
    const picture = el.value!.parentElement!;
    const frame = within === undefined ? picture : picture.closest(within);
    listened = frame instanceof Element ? frame : picture;
    resized.observe(picture);
    if (listened !== picture) {
        resized.observe(listened);
    }
    changed.observe(listened, attribute === undefined ? { childList: true, subtree: true } : { childList: true, subtree: true, attributeFilter: [attribute] });
    listened.addEventListener(`scroll`, look, { capture: true, passive: true });
    // Drawn with what stands on it already there and no cover over them: lit in its first frame, or the evening goes out
    // on the way to a page of the same picture and comes up again once it is there.
    if (!covered.value && listened.querySelector(plates) !== null) {
        read();
    }
});
onBeforeUnmount(() => {
    listened?.removeEventListener(`scroll`, look, { capture: true });
    resized.disconnect();
    changed.disconnect();
    clearTimeout(settling);
    clearTimeout(moving);
    waiting();
});
</script>

<template>
    <div ref="el" class="board-light" :class="{ 'board-light-part': part }" aria-hidden="true" :style="style" />
</template>
