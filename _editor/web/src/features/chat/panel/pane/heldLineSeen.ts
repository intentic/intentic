import { nextTick, onScopeDispose, ref, type Ref, watch } from "vue";

// Whether the held message's own line (ChatHeldMessages: "Not sent · why", and its press) is on screen: inside the
// transcript's scroller and clear of the composer stuck over its foot. The bar above the composer (ChatWaitingBar)
// repeats a memory hold only while it is not, since both on screen at once read as two things waiting, and the line
// is the fuller of the two (the figures, the raise, a press that leaves bookings on their time).

/** Marks the held line's press row, so the bar can find it in its own pane. */
export const HELD_PRESS_ATTR = `data-held-press`;

// How much of the line counts as all of it: its box lands on fractions of a pixel.
const WHOLE = 0.98;

/**
 * Seen or not, kept current while `key` names a hold (re-read whenever it changes, the line mounting on the next tick).
 * A pane where the line cannot be found, or a window with no layout to measure, counts it unseen: the bar then says it,
 * which is the safe way to be wrong.
 */
export const useHeldLineSeen = (
    anchor: Readonly<Ref<HTMLElement | null | undefined>>,
    key: Readonly<Ref<string | undefined>>,
): Readonly<Ref<boolean>> => {
    const seen = ref(false);
    let release: (() => void) | undefined;

    const follow = (): void => {
        release?.();
        release = undefined;
        seen.value = false;
        const scroller = anchor.value?.closest<HTMLElement>(`.chat-scroller`);
        const line = scroller?.querySelector<HTMLElement>(`[${HELD_PRESS_ATTR}]`);
        if (key.value === undefined || scroller === null || scroller === undefined || line === null || line === undefined) {
            return;
        }
        const footer = scroller.querySelector<HTMLElement>(`.chat-footer`);
        // The browser answers this from the layout it has already done. Asking the boxes themselves on every scroll made
        // it lay the transcript out a second time in each frame that pinned a prompt (2026-12-22).
        let sight: IntersectionObserver | undefined;
        const look = (): void => {
            sight?.disconnect();
            sight = new IntersectionObserver(
                (entries) => {
                    // An unlaid line (display none, a test window) meets the view at zero height: not seen.
                    const entry = entries.at(-1);
                    seen.value = entry !== undefined && entry.boundingClientRect.height > 0 && entry.intersectionRatio >= WHOLE;
                },
                // The composer covers the view's foot for as tall as it stands.
                { root: scroller, rootMargin: `0px 0px -${footer?.offsetHeight ?? 0}px 0px`, threshold: [0, WHOLE, 1] },
            );
            sight.observe(line);
        };
        if (typeof IntersectionObserver === `undefined`) {
            return;
        }
        look();
        // The composer growing covers more of the view without a scroll.
        const sizes = footer === null || typeof ResizeObserver === `undefined` ? undefined : new ResizeObserver(look);
        if (footer !== null) {
            sizes?.observe(footer);
        }
        release = () => {
            sight?.disconnect();
            sizes?.disconnect();
        };
    };

    watch([key, anchor], () => void nextTick(follow), { immediate: true });
    onScopeDispose(() => release?.());
    return seen;
};
