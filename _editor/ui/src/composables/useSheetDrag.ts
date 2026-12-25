import { nextTick, onScopeDispose } from "vue";
import { FLING, SETTLE, springTiming } from "../motion/spring.js";
import { commits, lockAxis, rubberBand, velocityTracker } from "../motion/swipe.js";

/* PULLING A PHONE'S SHEET DOWN TO PUT IT AWAY, for both boxes that dock to the bottom edge: <BottomSheet> and a <Modal> on
   a phone. One physics for the two, since to the thumb they are one thing. */

// Past this much downward travel a release dismisses, before its speed is counted; a flick dismisses well short of it
// and a flick back up keeps the sheet (motion/swipe.ts `commits`). Under it the sheet springs back to its docked place.
const DISMISS_PX = 96;
// What the dimmed page behind keeps of its dimming at the sheet's full drop: it lightens with the drag, so how far the
// sheet has gone is felt in the whole screen, not only in the sheet.
const MASK_FLOOR = 0.25;

// The box PrimeVue slides, whichever of its two components drew it. Its parent is the dimmed mask.
const PANEL = `.p-drawer, .p-dialog`;

/**
 * Whether a pull down that starts on `target` has nothing left to scroll up to, anywhere between it and the sheet: a list
 * that scrolls inside the sheet's own scroller keeps its drag until it is at its top. An element that refuses the browser's
 * gestures (`touch-action: none`: a map, a slider) is handling the finger itself.
 */
export const pullsSheet = (target: Element | null, sheet: Element): boolean => {
    const view = sheet.ownerDocument.defaultView;
    for (let el = target; el !== null && el !== sheet; el = el.parentElement) {
        if (el.scrollTop > 0 || view?.getComputedStyle(el).touchAction === `none`) {
            return false;
        }
    }
    return true;
};

export interface SheetDrag {
    /** The handle's own events: any primary pointer moves the sheet by it. Needs `touch-action: none` on the element. */
    readonly grip: { down(event: PointerEvent): void; move(event: PointerEvent): void; up(event: PointerEvent): void };
    /** Hears the finger on `el`, the sheet or its scroller, until the returned stop is called. */
    listen(el: HTMLElement): () => void;
}

export interface SheetDragOptions {
    readonly close: () => void;
    /** Answers after `close` whether the sheet's owner let it go: one that keeps it (a save under way) gets it back. */
    readonly isOpen: () => boolean;
    /** False while the sheet waits for a decision and a pull must not put it away. */
    readonly allowed?: () => boolean;
}

export const useSheetDrag = ({ close, isOpen, allowed = () => true }: SheetDragOptions): SheetDrag => {
    let panel: HTMLElement | undefined;
    let mask: HTMLElement | undefined;
    let maskBase = ``;
    let startY = 0;
    let travel = 0;
    let height = 0;
    let dragging = false;
    let running: Animation | undefined;
    const track = velocityTracker();

    // The mask's dimming at a drop of `y`. Its colour, not its opacity: the sheet is drawn inside the mask and would fade with it.
    const maskAt = (y: number): string =>
        y <= 0 || height === 0
            ? maskBase
            : `color-mix(in srgb, ${maskBase} ${Math.round(100 * (1 - (1 - MASK_FLOOR) * Math.min(1, y / height)))}%, transparent)`;

    const draw = (y: number): void => {
        travel = y;
        if (panel !== undefined) {
            panel.style.transform = y === 0 ? `` : `translate3d(0, ${y}px, 0)`;
        }
        // Through the theme's own variable: the mask's arrival is a CSS animation that holds its last frame, and that
        // outranks an inline colour, but it reads its colour from this variable on every frame.
        if (y <= 0) {
            mask?.style.removeProperty(`--px-mask-background`);
        } else {
            mask?.style.setProperty(`--px-mask-background`, maskAt(y));
        }
    };

    // Where the sheet stands now, a spring in flight included, so a finger can catch it mid-way.
    const standing = (): number => {
        if (panel === undefined || running === undefined) {
            return travel;
        }
        const y = new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42;
        running.cancel();
        running = undefined;
        return y;
    };

    const hold = (on: boolean): void => {
        for (const el of [panel, mask]) {
            if (el !== undefined) {
                el.style.transition = on ? `none` : ``;
            }
        }
        if (panel !== undefined) {
            panel.style.willChange = on ? `transform` : ``;
        }
    };

    // A drag takes the sheet `from` the element it started on; false where that is not inside an open sheet.
    const start = (y: number, at: number, from: Element | null | undefined): boolean => {
        panel = from?.closest<HTMLElement>(PANEL) ?? undefined;
        if (panel === undefined) {
            return false;
        }
        mask = panel.parentElement ?? undefined;
        maskBase = mask === undefined ? `` : getComputedStyle(mask).backgroundColor;
        height = panel.offsetHeight;
        dragging = true;
        travel = standing();
        startY = y - travel;
        track.reset();
        track.push(at, y);
        // The theme eases the panel's transform and its mask's colour; under a finger that easing is lag, and under one
        // of these springs it is a second animation fighting the first. Handed back once the sheet is at rest.
        hold(true);
        return true;
    };

    const move = (y: number, at: number): void => {
        track.push(at, y);
        const raw = y - startY;
        // Down follows the finger; up stretches a little and gives, since the sheet is docked to the bottom edge it would lift off.
        draw(raw >= 0 ? raw : rubberBand(raw, height * 0.15));
    };

    // Back to its docked place, on a spring carrying the release: it used to jump there in one frame.
    const settle = (sheet: HTMLElement, from: number, velocity: number): void => {
        const timing = springTiming(-from, -velocity, SETTLE);
        const dimmed = maskAt(Math.max(0, from));
        draw(0);
        if (timing.duration <= 0 || typeof sheet.animate !== `function`) {
            hold(false);
            return;
        }
        const run = sheet.animate([{ transform: `translate3d(0, ${from}px, 0)` }, { transform: `translate3d(0, 0, 0)` }], timing);
        running = run;
        mask?.animate([{ backgroundColor: dimmed }, { backgroundColor: maskBase }], timing);
        run.finished.then(
            () => {
                if (running === run && !dragging) {
                    running = undefined;
                    hold(false);
                }
            },
            () => {},
        );
    };

    // Out at the finger's speed and held there: PrimeVue's own leave then plays under this, out of sight, and the mask fades
    // from the dimming the drag left it at rather than from its full dimming back again.
    const leave = (sheet: HTMLElement, from: number, velocity: number): void => {
        const to = height + 16;
        const timing = springTiming(to - from, velocity, FLING);
        const out: Animation[] = [];
        if (timing.duration > 0 && typeof sheet.animate === `function`) {
            out.push(
                sheet.animate([{ transform: `translate3d(0, ${from}px, 0)` }, { transform: `translate3d(0, ${to}px, 0)` }], {
                    ...timing,
                    fill: `forwards`,
                }),
            );
            const faded = mask?.animate([{ backgroundColor: maskAt(from) }, { backgroundColor: `transparent` }], {
                duration: timing.duration,
                easing: `ease-out`,
                fill: `forwards`,
            });
            if (faded !== undefined) {
                out.push(faded);
            }
        }
        travel = 0;
        close();
        void nextTick(() => {
            if (isOpen()) {
                out.forEach((run) => run.cancel());
                settle(sheet, from, 0);
            }
        });
    };

    const end = (at: number, ended: boolean): void => {
        if (!dragging || panel === undefined) {
            return;
        }
        dragging = false;
        const velocity = track.velocity(at);
        // A cancel is the browser taking the touch back: never a dismissal.
        if (ended && height > 0 && commits({ travel, velocity, extent: height }, DISMISS_PX / height)) {
            leave(panel, travel, velocity);
        } else {
            settle(panel, travel, velocity);
        }
    };

    const grip: SheetDrag[`grip`] = {
        down: (event) => {
            if (event.pointerType === `mouse` && event.button !== 0) {
                return;
            }
            const el = event.currentTarget;
            if (el instanceof HTMLElement && start(event.clientY, event.timeStamp, el)) {
                el.setPointerCapture(event.pointerId);
            }
        },
        move: (event) => {
            if (dragging) {
                move(event.clientY, event.timeStamp);
            }
        },
        up: (event) => end(event.timeStamp, event.type === `pointerup`),
    };

    // The content moves the sheet too, pulled down from its very top, the way a phone's own sheets go: the handle is a strip
    // a thumb misses, and a list already at its top has nowhere further up to go. Touch events, since the scroller keeps its
    // own scroll for every other drag: only a pull down from the top is refused to it, in its first moves (motion/swipe.ts).
    const listen = (el: HTMLElement): (() => void) => {
        let pulling: { readonly id: number; readonly x: number; readonly y: number } | undefined;
        let decided = false;
        const touchOf = (event: TouchEvent): Touch | undefined => [...event.changedTouches].find((touch) => touch.identifier === pulling?.id);
        const onStart = (event: TouchEvent): void => {
            // A second finger during a pull puts the sheet back, instead of leaving it stuck where the first one had it.
            if (event.touches.length !== 1) {
                if (pulling !== undefined && decided) {
                    end(event.timeStamp, false);
                }
                pulling = undefined;
                decided = false;
                return;
            }
            const touch = event.changedTouches[0];
            const sheet = el.closest(PANEL);
            const free = allowed() && sheet !== null && event.target instanceof Element && pullsSheet(event.target, sheet);
            pulling = touch !== undefined && free ? { id: touch.identifier, x: touch.clientX, y: touch.clientY } : undefined;
            decided = false;
        };
        const onMove = (event: TouchEvent): void => {
            const touch = pulling === undefined ? undefined : touchOf(event);
            if (pulling === undefined || touch === undefined) {
                return;
            }
            if (!decided) {
                const dy = touch.clientY - pulling.y;
                const axis = lockAxis(touch.clientX - pulling.x, dy);
                if (axis === undefined) {
                    return;
                }
                if (axis === `x` || dy < 0 || !event.cancelable || !start(touch.clientY, event.timeStamp, el)) {
                    pulling = undefined;
                    return;
                }
                decided = true;
                // From where the finger is now, so the sheet does not jump by the slop it took to decide.
                startY = touch.clientY - travel;
            }
            event.preventDefault();
            move(touch.clientY, event.timeStamp);
        };
        const onEnd = (event: TouchEvent): void => {
            if (pulling !== undefined && touchOf(event) !== undefined) {
                pulling = undefined;
                if (decided) {
                    end(event.timeStamp, event.type === `touchend`);
                }
            }
        };
        el.addEventListener(`touchstart`, onStart, { passive: true });
        // Not passive, so a pull can be refused to the scroller.
        el.addEventListener(`touchmove`, onMove, { passive: false });
        el.addEventListener(`touchend`, onEnd, { passive: true });
        el.addEventListener(`touchcancel`, onEnd, { passive: true });
        return () => {
            el.removeEventListener(`touchstart`, onStart);
            el.removeEventListener(`touchmove`, onMove);
            el.removeEventListener(`touchend`, onEnd);
            el.removeEventListener(`touchcancel`, onEnd);
        };
    };

    onScopeDispose(() => running?.cancel());

    return { grip, listen };
};
