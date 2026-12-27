<script setup lang="ts">
import { afterResize } from "@intentic/ui";
import { lessMotion } from "@intentic/ui/motion";
import { type CSSProperties, computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { lastLight, type Light, lightStyle } from "../../../skins/lastLight";
import { type Box, lightFor } from "./view/boardLight";
import { BOARD_COVER } from "./view/boardOpening";
import { TRAY } from "./view/cornerCut";

// The lit copy of the Sunset skin's picture over the one at rest (sunset.css `.board-light`), let through where
// boardLight.ts finds room for it. It never slides: a light that has to move goes down where it is and comes up where it
// is going, since a glow crossing the board pulls the eye off the cards. Opacity alone moves, on the compositor, and only
// when the cards' places have changed. A board is lit by the time it is first seen: coming up over the cards' first two
// seconds, the ground behind them was still changing long after they stood.

// What hides the picture. Lane by lane they are cut to the box they scroll in.
const PLATES = `.session-card, .child-tray, .board-plate`;
const LANE = `[data-lane-box]`;
// Cards arrive, fold and slide for a moment before they stand where they will.
const SETTLE_MS = 600;
// As long as sunset.css takes to put the light out.
const DOWN_MS = 1_800;

const el = ref<HTMLElement>();
const light = ref<Light>();
const down = ref(false);
const covered = inject(BOARD_COVER, () => ref(false), true);
// Lit under the cover, at once.
const atOnce = ref(true);

const style = computed<CSSProperties>(() => {
    if (light.value === undefined) {
        return { opacity: 0 };
    }
    return { ...lightStyle(light.value), ...(down.value ? { opacity: 0 } : {}), transition: atOnce.value ? `none` : undefined };
});

// Stacked, the lanes scroll with the page and have no box (laneBox.ts draws it as `contents`): nothing to cut to.
const cut = (plate: Box, lane: Box | undefined): Box =>
    lane === undefined || lane.bottom === lane.top ? plate : { left: plate.left, right: plate.right, top: Math.max(plate.top, lane.top), bottom: Math.min(plate.bottom, lane.bottom) };

const platesOn = (board: HTMLElement): Box[] => {
    const lanes = new Map([...board.querySelectorAll(LANE)].map((lane) => [lane, lane.getBoundingClientRect()] as const));
    return [...board.querySelectorAll(PLATES)].map((plate) => {
        const lane = plate.closest(LANE);
        return cut(plate.getBoundingClientRect(), lane === null ? undefined : lanes.get(lane));
    });
};

watch(light, (now) => {
    lastLight.value = now;
});

let moving: ReturnType<typeof setTimeout> | undefined;
const read = (): void => {
    const board = el.value?.parentElement;
    if (!board || moving !== undefined) {
        return;
    }
    const next = lightFor(board.getBoundingClientRect(), platesOn(board), { width: globalThis.innerWidth, height: globalThis.innerHeight }, light.value);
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
    settling ??= setTimeout(() => {
        atOnce.value = false;
        settling = undefined;
        waiting = afterResize(read);
    }, SETTLE_MS);
};

// The frame the cover starts to lift in, with every card where it will stay.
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
onMounted(() => {
    const board = el.value!.parentElement!;
    resized.observe(board);
    changed.observe(board, { childList: true, subtree: true, attributeFilter: [TRAY] });
    board.addEventListener(`scroll`, look, { capture: true, passive: true });
});
onBeforeUnmount(() => {
    el.value?.parentElement?.removeEventListener(`scroll`, look, { capture: true });
    resized.disconnect();
    changed.disconnect();
    clearTimeout(settling);
    clearTimeout(moving);
    waiting();
});
</script>

<template>
    <div ref="el" class="board-light" aria-hidden="true" :style="style" />
</template>
