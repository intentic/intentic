import { canAnimate, FOLD_EASE, FOLD_MS, lessMotion } from "@intentic/ui/motion";
import { nextTick, type Ref } from "vue";

// USAGE LEFT SHRINKS AND GROWS between its one row and its whole column, as Vue <Transition> hooks on the two. Its foot
// stands still and its top edge travels: both drawings are pinned to the foot at their own height while it does, one
// fading out as the other fades in, so no figure moves or rewraps on the way. Until 2026-12-22 it swapped in one frame.
//
// This one animates `height`, where a tray's fold only slides (motion/fold.ts): the panel is a rounded pane of glass, and
// scaling or clipping it would bend or lose its edge. While the cards above scroll, their box takes up the difference
// frame by frame, so its dissolving foot (cornerFit.ts) rides the panel's edge. When they are cut to whole cards instead
// (`held`), the panel keeps its final place in the layout from the first frame, so they are cut once.
export const useCapacityFold = (panel: Readonly<Ref<HTMLElement | undefined>>, held: () => boolean) => {
    let from = 0;
    let sizing: Animation | undefined;

    const pin = (view: HTMLElement, height: number): void => {
        Object.assign(view.style, { position: `absolute`, insetInline: `0`, bottom: `0`, height: `${height}px` });
    };
    const unpin = (view: HTMLElement): void => {
        Object.assign(view.style, { position: ``, insetInline: ``, bottom: ``, height: `` });
    };
    const still = (view: Element): boolean => lessMotion() || !canAnimate(view) || !canAnimate(panel.value);

    return {
        // Read before anything is pinned: mid-way through a fold, that is the height it has reached.
        beforeLeave: (view: Element): void => {
            if (still(view) || !(view instanceof HTMLElement) || panel.value === undefined) {
                return;
            }
            from = panel.value.offsetHeight;
            pin(view, view.offsetHeight);
            view.style.pointerEvents = `none`;
        },
        leave: (view: Element, done: () => void): void => {
            if (still(view)) {
                done();
                return;
            }
            const fade = view.animate([{ opacity: 0 }], { duration: FOLD_MS / 2, easing: `ease-out`, fill: `forwards` });
            fade.finished.then(done, done);
        },
        enter: async (view: Element, done: () => void): Promise<void> => {
            if (still(view)) {
                done();
                return;
            }
            // The column shows its insides in a render of its own (Await), still before this frame paints.
            await nextTick();
            const box = panel.value;
            if (box === undefined || !(view instanceof HTMLElement) || !view.isConnected) {
                done();
                return;
            }
            sizing?.cancel();
            const to = box.offsetHeight;
            pin(view, view.offsetHeight);
            Object.assign(box.style, { overflow: `clip`, flexShrink: `0` });
            const timing = { duration: FOLD_MS, easing: FOLD_EASE };
            view.animate([{ opacity: 0 }, { opacity: 1 }], timing);
            const run = box.animate(
                [
                    { height: `${from}px`, marginTop: held() ? `${to - from}px` : `0px` },
                    { height: `${to}px`, marginTop: `0px` },
                ],
                timing,
            );
            sizing = run;
            run.finished.then(
                () => {
                    Object.assign(box.style, { overflow: ``, flexShrink: `` });
                    unpin(view);
                    done();
                },
                // Cut short by the next fold, which has the panel's styles now.
                () => {},
            );
        },
    };
};
