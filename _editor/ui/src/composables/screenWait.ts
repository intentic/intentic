import { onBeforeUnmount, onMounted, watch } from "vue";
import { regionWaits, type Waiting } from "../components/feedback/regionsOut.js";

/**
 * Has the screen being left stand over the one this is drawn on (../motion/stage.ts) for as long as `waiting` says there is
 * something here not to be seen yet. What is drawn by <Await> says so by itself; this is for a screen that puts itself
 * together over a few frames.
 */
export const useScreenWait = (waiting: () => boolean, how?: Waiting): void => {
    const region = {};
    onMounted(() => watch(waiting, (isOut) => regionWaits(region, isOut, how), { flush: `post`, immediate: true }));
    onBeforeUnmount(() => regionWaits(region, false));
};
