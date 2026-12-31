import { canAnimate, lockAxis, rubberBand, SETTLE, springTiming, tick } from "@intentic/ui/motion";
import { onBeforeUnmount, type Ref } from "vue";
import { swipeBelongsElsewhere } from "../../agents/review/pager/swipeYields";

// A THUMB DRAGS A MESSAGE ASIDE TO ANSWER IT, as phones' messengers have it: the message follows the finger to the right,
// the answer's arrow comes up behind it, a tick says the line is crossed, and letting go past it answers. The message
// springs back either way, since nothing was done to it. Down is the page's scroll and a wide block's sideways scroll is
// its own (swipeYields.ts); the same press is in the message's sheet, so the drag is only ever the quick way to it.

// Where a release answers, and how far past it the message still gives.
const ANSWER_AT = 56;
const GIVE = 48;

export const useSwipeToReply = (body: Readonly<Ref<HTMLElement | null>>, mark: Readonly<Ref<HTMLElement | null>>, answer: () => (() => void) | undefined) => {
    let pointer: number | undefined;
    let startX = 0;
    let startY = 0;
    let sideways = false;
    let drawn = 0;
    let armed = false;

    const paint = (x: number): void => {
        drawn = x;
        const share = Math.min(1, x / ANSWER_AT);
        if (body.value !== null) {
            body.value.style.transform = x === 0 ? `` : `translate3d(${x}px, 0, 0)`;
        }
        if (mark.value !== null) {
            mark.value.style.opacity = `${share}`;
            mark.value.style.scale = `${0.6 + 0.4 * share}`;
        }
        if (share >= 1 !== armed) {
            armed = share >= 1;
            if (armed) {
                tick();
            }
        }
    };
    const settle = (): void => {
        const from = drawn;
        paint(0);
        if (from !== 0 && canAnimate(body.value)) {
            body.value.animate([{ transform: `translate3d(${from}px, 0, 0)` }, { transform: `none` }], springTiming(from, 0, SETTLE));
        }
    };
    const end = (): void => {
        pointer = undefined;
        sideways = false;
    };

    const onDown = (event: PointerEvent): void => {
        if (event.pointerType === `mouse` || !event.isPrimary || pointer !== undefined || answer() === undefined) {
            return;
        }
        pointer = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
    };
    const onMove = (event: PointerEvent): void => {
        if (event.pointerId !== pointer) {
            return;
        }
        const dx = event.clientX - startX;
        if (!sideways) {
            const axis = lockAxis(dx, event.clientY - startY);
            if (axis === undefined) {
                return;
            }
            const host = event.currentTarget;
            if (axis === `y` || dx < 0 || !(host instanceof HTMLElement) || swipeBelongsElsewhere(event.target, host)) {
                end();
                return;
            }
            sideways = true;
            host.setPointerCapture(event.pointerId);
        }
        paint(dx <= ANSWER_AT ? Math.max(0, dx) : ANSWER_AT + rubberBand(dx - ANSWER_AT, GIVE));
    };
    const onUp = (event: PointerEvent): void => {
        if (event.pointerId !== pointer) {
            return;
        }
        // A cancel is the browser taking the touch (its own gesture, a scroll): never an answer.
        const answers = sideways && armed && event.type === `pointerup`;
        end();
        settle();
        if (answers) {
            answer()?.();
        }
    };
    onBeforeUnmount(end);
    return { pointerdown: onDown, pointermove: onMove, pointerup: onUp, pointercancel: onUp };
};
