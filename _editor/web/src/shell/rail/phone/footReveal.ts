import { lockAxis, tick } from "@intentic/ui/motion";
import { onBeforeUnmount, onMounted, type Ref } from "vue";

// THE SANDBOX BAR, ON CALL. The bar of sandboxes along the board's foot (PhoneSandboxBar.vue) is put away until asked
// for (2026-12-14: the owner wanted the board's height back): a finger drawn up from the board's foot brings it up, and
// one drawn down on it puts it away again. The rail's sandbox logo does the same with a press (MobileRail.vue).
//
// Touch events, as the edge swipe back (edgeBack.ts) and for its reason: the board's list scrolls under the same finger,
// and a touchmove can still be refused before the browser's scroll takes it.

/** How far up from the board's foot a touch may start and still be the swipe that brings the bar up. */
const FOOT_PX = 32;
/** How far the finger travels along its axis before the bar answers. */
export const REVEAL_PX = 28;

/** What a finger's travel does, given where it started: `open`, `close`, or undefined while it decides nothing. */
export const footSwipe = (from: `foot` | `bar`, dx: number, dy: number): `open` | `close` | `drop` | undefined => {
    const axis = lockAxis(dx, dy);
    if (axis === undefined) {
        return undefined;
    }
    if (axis === `x`) {
        return `drop`;
    }
    if (from === `foot`) {
        return dy <= -REVEAL_PX ? `open` : dy > 0 ? `drop` : undefined;
    }
    return dy >= REVEAL_PX ? `close` : dy < 0 ? `drop` : undefined;
};

export interface FootRevealHost {
    /** Where touches are heard: the board's page. */
    readonly surface: Readonly<Ref<HTMLElement | undefined>>;
    /** The bar's own frame, where a downward swipe puts it away. */
    readonly bar: Readonly<Ref<HTMLElement | undefined>>;
    /** Whether there is a bar to call at all (more than one sandbox, on the board). */
    readonly available: () => boolean;
    readonly open: Readonly<Ref<boolean>>;
}

export function useFootReveal(host: FootRevealHost): void {
    let finger: { readonly id: number; readonly x: number; readonly y: number; readonly from: `foot` | `bar` } | undefined;
    // A finger that has already moved the bar: the rest of its travel is the bar's too, never the list's scroll.
    let spent: number | undefined;

    const touchOf = (list: TouchList, id: number | undefined): Touch | undefined => {
        for (let i = 0; i < list.length; i += 1) {
            const touch = list.item(i);
            if (id !== undefined && touch?.identifier === id) {
                return touch;
            }
        }
        return undefined;
    };

    const onStart = (event: TouchEvent): void => {
        finger = undefined;
        spent = undefined;
        const touch = event.touches.length === 1 ? event.touches.item(0) : null;
        const surface = host.surface.value;
        if (touch === null || surface === undefined || !host.available()) {
            return;
        }
        if (host.open.value) {
            const bar = host.bar.value;
            if (bar !== undefined && event.target instanceof Node && bar.contains(event.target)) {
                finger = { id: touch.identifier, x: touch.clientX, y: touch.clientY, from: `bar` };
            }
            return;
        }
        if (touch.clientY >= surface.getBoundingClientRect().bottom - FOOT_PX) {
            finger = { id: touch.identifier, x: touch.clientX, y: touch.clientY, from: `foot` };
        }
    };

    const onMove = (event: TouchEvent): void => {
        if (spent !== undefined && touchOf(event.changedTouches, spent) !== undefined && event.cancelable) {
            event.preventDefault();
            return;
        }
        const touch = finger === undefined ? undefined : touchOf(event.changedTouches, finger.id);
        if (finger === undefined || touch === undefined) {
            return;
        }
        const verdict = footSwipe(finger.from, touch.clientX - finger.x, touch.clientY - finger.y);
        if (verdict === undefined) {
            // Still deciding, on a vertical: the list under the finger does not scroll for it meanwhile.
            if (finger.from === `foot` && event.cancelable && Math.abs(touch.clientY - finger.y) > Math.abs(touch.clientX - finger.x)) {
                event.preventDefault();
            }
            return;
        }
        const id = finger.id;
        finger = undefined;
        if (verdict === `drop`) {
            return;
        }
        spent = id;
        if (event.cancelable) {
            event.preventDefault();
        }
        host.open.value = verdict === `open`;
        tick();
    };

    const onEnd = (): void => {
        finger = undefined;
        spent = undefined;
    };

    let heard: HTMLElement | undefined;
    onMounted(() => {
        heard = host.surface.value;
        heard?.addEventListener(`touchstart`, onStart, { passive: true });
        heard?.addEventListener(`touchmove`, onMove, { passive: false });
        heard?.addEventListener(`touchend`, onEnd, { passive: true });
        heard?.addEventListener(`touchcancel`, onEnd, { passive: true });
    });
    onBeforeUnmount(() => {
        heard?.removeEventListener(`touchstart`, onStart);
        heard?.removeEventListener(`touchmove`, onMove);
        heard?.removeEventListener(`touchend`, onEnd);
        heard?.removeEventListener(`touchcancel`, onEnd);
    });
}
