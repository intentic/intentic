import { onScopeDispose, ref, watch, type Ref } from "vue";

// When a wait is allowed to be seen: gated by two thresholds, so a fast answer paints no placeholder
// and a slow one, once shown, holds long enough to register rather than flicker. `subject` is what's
// being waited on; switching it drops the hold immediately rather than holding a stale outline over
// something else.

// Under this, an answer reads as immediate; nothing should be drawn below it.
export const REVEAL_DELAY_MS = 200;
// The same for a page somebody has just pressed for: its answer reads as immediate only if it is there by the next frame or
// two, since what stands in its place meanwhile is an empty pane. Long enough for what the cache already holds to be drawn
// without a placeholder flashing before it.
export const PAGE_REVEAL_DELAY_MS = 40;
// None under a turn between two screens (../motion/turn.ts): the one being left stands over this one until it is whole, so
// nobody sees the placeholder unless the turn has to open onto it, and then it has to be there.
export const TURN_REVEAL_DELAY_MS = 0;
// Long enough that a revealed outline registers as a state, not a blink.
export const MINIMUM_HOLD_MS = 400;

// `hold` is how long a placeholder stays up once shown: 0 where it is the answer's own outline, which the answer can take
// the place of at any moment without anything blinking. It is told how long this one has stood. `delay` is how long a wait runs before it is shown at all.
export const useLoadingReveal = (
    loading: Ref<boolean>,
    subject: Ref<string>,
    hold: (stood: number) => number = () => MINIMUM_HOLD_MS,
    delay: () => number = () => REVEAL_DELAY_MS,
): Ref<boolean> => {
    const revealed = ref(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let revealedAt = 0;
    const cancel = (): void => {
        clearTimeout(timer);
        timer = undefined;
    };

    watch(
        [loading, subject],
        ([isLoading], previous) => {
            cancel();
            // A subject change resets rather than transitions: whatever was on screen belonged to the old one.
            if (previous !== undefined && previous[1] !== subject.value) {
                revealed.value = false;
            }
            if (isLoading) {
                // Already visible: this wait joins the one on screen instead of re-arming its delay.
                if (revealed.value) {
                    return;
                }
                timer = setTimeout(() => {
                    revealed.value = true;
                    revealedAt = Date.now();
                }, delay());
                return;
            }
            if (!revealed.value) {
                return;
            }
            const stood = Date.now() - revealedAt;
            const remaining = hold(stood) - stood;
            if (remaining <= 0) {
                revealed.value = false;
                return;
            }
            timer = setTimeout(() => (revealed.value = false), remaining);
        },
        { immediate: true },
    );

    onScopeDispose(cancel);
    return revealed;
};
