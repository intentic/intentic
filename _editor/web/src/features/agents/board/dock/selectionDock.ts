import { lessMotion } from "@intentic/ui/motion";
import { onBeforeUnmount, type Ref, shallowReadonly, shallowRef, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { sweepNow } from "../../../../models/fleet/board/selectionBlade";

// THE SELECTED CARD IS NEVER LOST. A session is selected from the rail, a link, a notification or a press an hour ago, and
// its card is wherever the lane put it since: scrolled off, or among those Finished has no room for. The board then looked as
// if nothing were selected. So while the card is out of sight in its lane, one line of it stands at the lane's edge it went
// past, pointing the way, and a press brings the card back. It never scrolls by itself: where a lane stands is the reader's.

export interface Docked {
    readonly lane: FleetLane;
    // The edge it went past.
    readonly edge: `above` | `below`;
}

// A sliver of a card at the lane's edge, or one dissolving there (laneBox.ts), is no card a reader has found. This much of
// it has to be clear, or half of one that is hardly taller. The inset at the top spares a routine's 34px row, first in a
// lane at rest: from 16px down, half of it still shows.
const CLEAR_PX = 24;
const INSET = { top: 28, bottom: 40 };
// Held back a moment, so a card on its way somewhere (the board opening, a lane closing ranks) docks nothing as it passes.
const SETTLE_MS = 250;

const LANES: ReadonlySet<string> = new Set<FleetLane>([`attention`, `active`, `finished`]);
const isLane = (name: string | undefined): name is FleetLane => name !== undefined && LANES.has(name);

export interface DockHost {
    // The selected session's card or row, where the board draws one.
    readonly card: () => HTMLElement | undefined;
    // Stacked, the lanes are one page that scrolls; beside each other, each scrolls in a box of its own.
    readonly narrow: Readonly<Ref<boolean>>;
    readonly page: Readonly<Ref<HTMLElement | undefined>>;
    // Finished lists every card it has, where it had taken this one out for want of room.
    readonly uncover: () => void;
}

/** Whether enough of a card shows to be found, from what an observer saw of it. */
export const inSight = (seen: { readonly isIntersecting: boolean; readonly shown: number; readonly height: number }): boolean =>
    seen.isIntersecting && seen.shown >= Math.min(CLEAR_PX, seen.height / 2);

/** Which edge a card out of sight went past. One not drawn at all is among those cut from Finished's foot. */
export const edgeOf = (card: { readonly top: number; readonly height: number }, root: { readonly top: number; readonly height: number }): Docked[`edge`] =>
    card.height > 0 && card.top + card.height / 2 < root.top + root.height / 2 ? `above` : `below`;

export const useSelectionDock = ({ card, narrow, page, uncover }: DockHost) => {
    const docked = shallowRef<Docked>();
    let settling: ReturnType<typeof setTimeout> | undefined;
    // Asked for by the strip, so its blade sweeps once it is there to be seen.
    let called = false;

    const clear = (): void => {
        clearTimeout(settling);
        settling = undefined;
        docked.value = undefined;
    };

    watch(
        [card, narrow, page] as const,
        ([el, stacked, scroller], _was, onCleanup) => {
            clear();
            const lane = el?.closest<HTMLElement>(`[data-lane]`)?.dataset[`lane`];
            const root = stacked ? scroller : el?.closest<HTMLElement>(`[data-lane-box]`);
            // A component-test DOM lays nothing out and has no observer: no card is ever out of sight there.
            if (el === undefined || !isLane(lane) || root === undefined || root === null || typeof IntersectionObserver === `undefined`) {
                return;
            }
            const point = (): void => {
                const edge = edgeOf(el.getBoundingClientRect(), root.getBoundingClientRect());
                if (docked.value?.edge !== edge) {
                    docked.value = { lane, edge };
                }
            };
            const seen = new IntersectionObserver(
                (entries) => {
                    const last = entries.at(-1);
                    if (last === undefined) {
                        return;
                    }
                    if (inSight({ isIntersecting: last.isIntersecting, shown: last.intersectionRect.height, height: last.boundingClientRect.height })) {
                        clear();
                        if (called) {
                            called = false;
                            sweepNow(el);
                        }
                        return;
                    }
                    settling ??= setTimeout(point, SETTLE_MS);
                },
                { root, rootMargin: `${-INSET.top}px 0px ${-INSET.bottom}px 0px`, threshold: [0, 0.25, 0.5, 0.75, 1] },
            );
            seen.observe(el);
            // Thrown from past one edge to past the other, it was never in sight for the observer to say so.
            const onScroll = (): void => {
                if (docked.value !== undefined) {
                    point();
                }
            };
            root.addEventListener(`scroll`, onScroll, { passive: true });
            onCleanup(() => {
                seen.disconnect();
                root.removeEventListener(`scroll`, onScroll);
                called = false;
            });
        },
        { immediate: true, flush: `post` },
    );
    onBeforeUnmount(clear);

    const scrollTo = (): void => card()?.scrollIntoView({ block: `center`, behavior: lessMotion() ? `auto` : `smooth` });
    /** Brings the card back to the middle of its lane. */
    const show = (): void => {
        const el = card();
        if (el === undefined) {
            return;
        }
        called = true;
        if (el.offsetParent !== null) {
            scrollTo();
            return;
        }
        uncover();
        // Two frames: the lane is drawn listing every card, then the corner's fit gives it its scroll (cornerFit.ts).
        requestAnimationFrame(() => requestAnimationFrame(scrollTo));
    };

    return { docked: shallowReadonly(docked), show };
};
