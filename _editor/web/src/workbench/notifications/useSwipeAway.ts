import { commits, FLING, lockAxis, SETTLE, springTiming, velocityTracker } from "@intentic/ui/motion";

/* A CARD OF THE LANE PUSHED OFF THE SCREEN BY A FINGER, either way: on a phone the lane lies over the page, so what it
   covers is behind it until it goes, and a receipt has no × of its own. One finger at a time, so one swipe at a time. */

// How much of the card's width a slow drag has to cover before a release sends it on; a flick goes well short of it.
const COMMIT_SHARE = 0.35;

// The lane's own leave (200ms) and a beat: a card still there by then was kept.
const KEPT_MS = 400;

interface Swipe {
    readonly card: HTMLElement;
    readonly pointer: number;
    readonly x: number;
    readonly y: number;
    readonly dismiss: () => void;
    travel: number;
    going: boolean;
}

export interface SwipeAway {
    down(event: PointerEvent, dismiss: (() => void) | undefined): void;
    move(event: PointerEvent): void;
    up(event: PointerEvent): void;
}

export const useSwipeAway = (): SwipeAway => {
    let swipe: Swipe | undefined;
    const track = velocityTracker();

    const play = (card: HTMLElement, from: number, to: number, speed: number): Animation | undefined => {
        const timing = springTiming(to - from, speed, to === 0 ? SETTLE : FLING);
        return timing.duration > 0 && typeof card.animate === `function`
            ? card.animate(
                  [
                      { transform: `translate3d(${from}px, 0, 0)`, opacity: 1 },
                      { transform: `translate3d(${to}px, 0, 0)`, opacity: to === 0 ? 1 : 0 },
                  ],
                  { ...timing, fill: to === 0 ? `none` : `forwards` },
              )
            : undefined;
    };

    return {
        down: (event, dismiss) => {
            if (
                swipe !== undefined ||
                dismiss === undefined ||
                event.pointerType === `mouse` ||
                !event.isPrimary ||
                !(event.currentTarget instanceof HTMLElement)
            ) {
                return;
            }
            swipe = { card: event.currentTarget, pointer: event.pointerId, x: event.clientX, y: event.clientY, dismiss, travel: 0, going: false };
            track.reset();
            track.push(event.timeStamp, event.clientX);
        },
        move: (event) => {
            if (swipe === undefined || event.pointerId !== swipe.pointer) {
                return;
            }
            const dx = event.clientX - swipe.x;
            if (!swipe.going) {
                const axis = lockAxis(dx, event.clientY - swipe.y);
                if (axis === `y`) {
                    swipe = undefined;
                }
                if (swipe === undefined || axis === undefined) {
                    return;
                }
                swipe.going = true;
                // From here on the finger is the card's: a release over its Undo is the end of a swipe, not a press.
                swipe.card.setPointerCapture(event.pointerId);
            }
            track.push(event.timeStamp, event.clientX);
            swipe.travel = dx;
            swipe.card.style.transform = `translate3d(${dx}px, 0, 0)`;
        },
        up: (event) => {
            const done = swipe;
            if (done === undefined || event.pointerId !== done.pointer) {
                return;
            }
            swipe = undefined;
            if (!done.going) {
                return;
            }
            const way = Math.sign(done.travel);
            const speed = track.velocity(event.timeStamp) * way;
            const extent = done.card.offsetWidth;
            done.card.style.transform = ``;
            if (event.type === `pointerup` && commits({ travel: Math.abs(done.travel), velocity: speed, extent }, COMMIT_SHARE)) {
                const out = play(done.card, done.travel, way * (extent + 24), speed);
                if (out === undefined) {
                    done.dismiss();
                    return;
                }
                const gone = (): void => {
                    done.dismiss();
                    // One its owner kept after all comes back, rather than standing off the screen unseen.
                    setTimeout(() => out.cancel(), KEPT_MS);
                };
                out.finished.then(gone, gone);
                return;
            }
            play(done.card, done.travel, 0, -speed);
        },
    };
};
