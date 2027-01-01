<!-- What the board is put together behind (view/boardOpening.ts), and all of an opening that moves: the board's own ground
     over the board, taken off once the whole of it stands. Fading this one flat layer rather than the board keeps every
     drop, corner and pane of glass as it will stay in every frame: glass inside a fading box has no picture left to blur.
     It lies beside the board and not in it, since a phone's board is its own scroller (AgentsView). -->
<script setup lang="ts">
import { canAnimate, lessMotion, useSeen } from "@intentic/ui/motion";
import { inject, ref } from "vue";
import LastLight from "../../../skins/LastLight.vue";
import { BOARD_COVER } from "./view/boardOpening";

// `plain`: no wallpaper, the board lies on the chat's surface (Agents.vue).
defineProps<{ plain: boolean }>();
const covered = inject(BOARD_COVER, () => ref(false), true);
const { isUnseen } = useSeen();

// Quick enough to read as one arrival, long enough not to be a cut. It sets off slowly: what the first frame resized is put
// right in the next, under a cover that has hardly moved.
const LIFT = { duration: 180, easing: `cubic-bezier(0.4, 0, 0.2, 1)` };
const lift = (cover: Element, done: () => void): void => {
    if (lessMotion() || isUnseen() || !canAnimate(cover)) {
        done();
        return;
    }
    const motion = cover.animate([{ opacity: 1 }, { opacity: 0 }], { ...LIFT, fill: `forwards` });
    motion.addEventListener(`finish`, done);
    motion.addEventListener(`cancel`, done);
};
</script>

<template>
    <Transition :css="false" @leave="lift">
        <!-- A press goes through it: what is under it is drawn already, or about to be. -->
        <div
            v-if="covered"
            class="board-cover pointer-events-none absolute inset-0 z-30"
            :class="plain ? `bg-card` : ``"
            aria-busy="true"
            aria-hidden="true"
            data-board-cover
        >
            <LastLight />
        </div>
    </Transition>
</template>
