import { onScopeDispose, readonly, type Ref, ref, watch } from "vue";

// THE GATE WAITS A MOMENT BEFORE IT SPEAKS (2026-12-07). A sandbox not opened yet in this page load has no workspace to
// paint (its tree is never kept on disk), so a switch to it from the rail stood the connecting card in front of the page
// for the second its daemon took to answer: a black canvas with a card flickering in the middle, then the page. The owner
// called that out. While the wait is one that ends by itself, the card is held back this long after the gate goes up
// for a sandbox, on the bare canvas. A quick connect never shows it; a slower one gets it, faded in, still within the
// time a reader expects a word. A verdict (refused, removed, sign-in) is said at once, and once the card has shown for a
// sandbox it stays up until the gate lifts, so the card never blinks out halfway through a wait.
export const GATE_HOLD_MS = 1_500;

/**
 * Whether the gate's card is being held back right now. `standing` names the sandbox the gate stands in front of
 * (undefined while no gate stands); `quiet` is whether its wait is still one that may end by itself in a moment.
 */
export const useGateHold = (standing: () => string | undefined, quiet: () => boolean, holdMs = GATE_HOLD_MS): Readonly<Ref<boolean>> => {
    const held = ref(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The sandbox whose card is held, and the one whose card has already shown during this gate.
    let holding: string | undefined;
    let spoken: string | undefined;
    const stop = (): void => {
        clearTimeout(timer);
        timer = undefined;
        holding = undefined;
        held.value = false;
    };
    // `pre`, Vue's default: this runs before the gate renders, so the card is held from its first frame, not after one.
    watch(
        [standing, quiet],
        ([sandbox, waiting]) => {
            if (sandbox === undefined) {
                stop();
                spoken = undefined;
                return;
            }
            if (!waiting) {
                stop();
                spoken = sandbox;
                return;
            }
            if (spoken === sandbox || holding === sandbox) {
                return;
            }
            clearTimeout(timer);
            holding = sandbox;
            held.value = true;
            timer = setTimeout(() => {
                stop();
                spoken = sandbox;
            }, holdMs);
        },
        { immediate: true },
    );
    onScopeDispose(() => clearTimeout(timer));
    return readonly(held);
};
