import { afterResize, layoutResizing } from "@intentic/ui";
import { canAnimate, FOLDS_TO, lessMotion, slideFrom } from "@intentic/ui/motion";
import type { BoardView } from "./boardView";
import { barBleed, LANE_BOX, type LaneRoom, NO_ROOM, roomIn, scrollBox, useBoxScroll } from "./laneBox";
import { cutCards, IN_TRAY, type LaneRoomLines, showCards, TRAY, trimCards, unitsIn } from "./cornerCut";
import { useCornerHeight } from "./cornerHeight";
import { type ComponentPublicInstance, computed, type CSSProperties, nextTick, onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";

// FINISHED BROKERS THE CORNER. While the host stands something in the board's bottom-right corner (Agents.vue: Usage left,
// when the chat beside the board has no room for it), the Finished lane is held to exactly the board's visible height and
// pinned there, so what stands at its foot is always whole on screen. What gives way is Finished's own cards: only those that fit whole above the corner
// are drawn, the rest join the lane's "N earlier" count (its header's fold). Pressing that (or opening the archive, or a
// filter listing every match) lets the lane scroll inside its own column. So does a tray unfolded past the room kept for
// it, a routine's earlier runs or a card's subagents, but on the cards already drawn: what stands above the row pressed
// stays where it is (cornerCut.ts). Scrolling, the corner still stands under the lane and is told it is `crowded`, so it
// can give the lane more room. With no corner the lane scrolls in its own column as the others do (laneBox.ts).
//
// The fit is read off the drawn cards, never estimated: every card of Finished's window is rendered, all are shown and
// measured, and the ones whose bottom falls past the lane's card box (less the tile board's "N earlier" row under them)
// are taken out, in one frame before it paints, so nothing flickers. What was drawn until then is seen going: the cards'
// foot travels over them, and the routines ride on it (cutEdge.ts).
//
// EVERY FRAME IS RIGHT, A DRAG'S INCLUDED. While a resize handle is dragged, the full read waits for the hand to rest or
// let go, as most measuring does (resizeGesture.ts). Two things cannot wait for it. The corner arriving or leaving, and
// Finished starting or stopping its own scroll, are read the moment they are drawn. And while the corner stands, every
// frame of the drag takes out whatever card has stopped fitting: a lane narrowing under the hand rewraps its cards taller.
// Until 2026-11-24 both waited for the drag to end, and cards ran down over the corner for as long as the hand moved. A
// card the drag took out comes back once the hand rests, fading in, as do the cards the corner gives back by leaving.
// Pinned or let go, the lane slides from where it stood rather than blinking to its new place.

export interface CornerFitHost {
    // A corner is drawn, and whether the board is stacked: a stacked board has no corner to hold, so the corner follows
    // its lanes there.
    readonly drawn: () => boolean;
    readonly narrow: Readonly<Ref<boolean>>;
    // How Finished is being read (expanded, the archive), a filter, and how many cards its window leaves out.
    readonly view: Readonly<Ref<BoardView>>;
    readonly filtering: Readonly<Ref<boolean>>;
    readonly hiddenFinished: Readonly<Ref<number>>;
    // Whether the fold is a row under the cards (a tile board, whose header has no room for it) rather than a header chip.
    readonly tailRow: () => boolean;
    // The chat on screen, whose account what stands in the corner draws (cornerHeight.ts `holdCorner`).
    readonly beside: () => string | undefined;
}

// How far the cut box lets its cards paint past its edge. A wallpaper's card drop reaches well below the card
// (skins/wallpapers.css), and this was 0.75rem, which sliced that drop into a hard-edged band just above the corner. Past
// the box it falls into the corner's top padding and under the corner's opaque card.
// The same margin above lets the first card's hover bar float over the header, as it does in every other lane. Browsers
// honour the margin only when BOTH axes are `clip`, so the box clips sideways too (`overflow-clip`, not
// `overflow-y-clip`): clipped on one axis, the margin was ignored and the bar was cut off at the header's foot.
const CLIP_MARGIN = `[overflow-clip-margin:2.5rem]`;

// Reads the box once a frame at most, after any resize handle rests or is released; mid-drag, keeps up once a frame.
// `changed` is told when what the box holds may stand otherwise, which a read of the same box at the same size need not ask.
const useWatchedBox = (
    box: Ref<HTMLElement | undefined>,
    scroller: Ref<HTMLElement | undefined>,
    { read, keepUp, changed }: { readonly read: () => void; readonly keepUp: () => void; readonly changed: () => void },
): (() => void) => {
    let frame = 0;
    const readOnFrame = (): void => {
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            read();
        });
    };
    let keepFrame = 0;
    const keepUpOnFrame = (): void => {
        keepFrame ||= requestAnimationFrame(() => {
            keepFrame = 0;
            keepUp();
        });
    };
    let waiting = (): void => {};
    const schedule = (): void => {
        waiting = afterResize(readOnFrame);
        if (layoutResizing.value) {
            keepUpOnFrame();
        }
    };
    const scheduleChanged = (): void => {
        changed();
        schedule();
    };
    const resized = new ResizeObserver(schedule);
    const mutated = new MutationObserver(scheduleChanged);
    // What stands in the corner, or Finished's routines over it, has set off for another height, and says which: read now,
    // before this frame paints, so the cards make room in the same move rather than frames behind it.
    const setOff = new MutationObserver((changes) => {
        if (!changes.some(({ target }) => target instanceof HTMLElement && target.hasAttribute(FOLDS_TO) && !target.matches(IN_TRAY))) {
            return;
        }
        changed();
        if (layoutResizing.value) {
            schedule();
        } else {
            read();
        }
    });
    watch(box, (cards, was) => {
        was?.removeEventListener(`transitionend`, scheduleChanged);
        mutated.disconnect();
        setOff.disconnect();
        if (cards !== undefined) {
            resized.observe(cards);
            if (cards.parentElement !== null) {
                setOff.observe(cards.parentElement, { subtree: true, attributeFilter: [FOLDS_TO] });
            }
            // A card arriving, leaving or rewording changes what fits, and so does a tray opening or shutting; a card
            // sliding in is read once it has landed.
            mutated.observe(cards, { childList: true, subtree: true, characterData: true, attributeFilter: [TRAY] });
            cards.addEventListener(`transitionend`, scheduleChanged);
        }
        scheduleChanged();
    });
    watch(scroller, (port) => {
        if (port !== undefined) {
            resized.observe(port);
        }
    });
    onMounted(schedule);
    onBeforeUnmount(() => {
        waiting();
        cancelAnimationFrame(frame);
        cancelAnimationFrame(keepFrame);
        resized.disconnect();
        mutated.disconnect();
        setOff.disconnect();
        // The cards can outlive the board, on a stage that keeps the page being left until the next is whole (ui Stage.vue), and a
        // transition ending there asked for a read of refs Vue had emptied.
        box.value?.removeEventListener(`transitionend`, scheduleChanged);
    });
    return schedule;
};

// PINNED OR LET GO, THE LANE SLIDES THERE. The corner arriving pins Finished to the top of the board's window and its
// leaving puts the lane back in the board's scroll, so on a scrolled board either one moves the whole column. It is drawn
// at its new place at once and plays the move back as a slide the compositor runs (fold.ts, FLIP), at most a screen's
// height of it. Not when the board stacks or unstacks, which moves every lane at once, nor for a query, which draws every
// lane anew: a slide there is measured twice across the whole board's layout, for cards that are no longer the same ones.
const useLaneSlide = (
    box: Readonly<Ref<HTMLElement | undefined>>,
    corner: () => boolean,
    { narrow, filtering }: Pick<CornerFitHost, `narrow` | `filtering`>,
): void => {
    const laneOf = (): HTMLElement | null | undefined => box.value?.closest<HTMLElement>(`[data-lane]`);
    let before: number | undefined;
    watch(
        [corner, filtering],
        ([, asked], [, was]) => {
            before = lessMotion() || narrow.value || asked !== was ? undefined : laneOf()?.getBoundingClientRect().top;
        },
        { flush: `pre` },
    );
    watch(
        corner,
        () => {
            const lane = laneOf();
            const was = before;
            before = undefined;
            if (was === undefined || narrow.value || !canAnimate(lane)) {
                return;
            }
            const reach = globalThis.innerHeight;
            const dy = Math.max(-reach, Math.min(reach, was - lane.getBoundingClientRect().top));
            if (Math.abs(dy) >= 0.5) {
                slideFrom(lane, dy);
            }
        },
        { flush: `post` },
    );
};

interface LaneCutHost extends Pick<CornerFitHost, `hiddenFinished` | `tailRow`> {
    readonly box: Readonly<Ref<HTMLElement | undefined>>;
    readonly active: Readonly<Ref<boolean>>;
    readonly listing: Readonly<Ref<boolean>>;
    readonly crowded: Readonly<Ref<boolean>>;
    // Told whether the lane holds more than the corner leaves it.
    readonly outgrown: Ref<boolean>;
    readonly lines: (cards: HTMLElement, folded: boolean, holds: string) => LaneRoomLines;
}
// THE CUT ITSELF, read again only when what it was read against has changed.
const useLaneCut = ({ box, active, listing, crowded, outgrown, lines: linesOf, hiddenFinished, tailRow }: LaneCutHost) => {
    // How many of the drawn cards are hidden for want of room.
    const cut = ref(0);
    // What the last cut was read against; undefined once anything in the box may stand otherwise.
    let cutAt: string | undefined;
    let cramped = false;
    // What the last cut left drawn, which the next one moves from.
    let seen: ReadonlySet<HTMLElement> = new Set();
    const changed = (): void => {
        cutAt = undefined;
    };
    const showAll = (cards: HTMLElement): void => {
        showCards(cards);
        seen = new Set();
        cut.value = 0;
    };
    const fitCards = (cards: HTMLElement): void => {
        const lines = linesOf(cards, crowded.value, `${unitsIn(cards).length} ${hiddenFinished.value} ${cards.parentElement?.clientWidth}`);
        // The corner folding under the lane resizes the box every frame, which moves no card unless the lane is cut to
        // what the folded corner leaves.
        const against = `${listing.value} ${lines.full} ${cramped ? lines.slim : ``} ${cards.clientWidth}`;
        if (against === cutAt) {
            return;
        }
        cutAt = against;
        // Listing, nothing is cut: a lane of eighty is not measured card by card to learn it.
        if (listing.value) {
            showAll(cards);
            return;
        }
        const fit = cutCards(cards, lines, hiddenFinished.value > 0, tailRow(), seen);
        seen = fit.seen;
        cut.value = fit.cut;
        cramped = fit.cramped;
        outgrown.value = fit.gives;
    };
    const cutNow = (): void => {
        const cards = box.value;
        if (cards === undefined) {
            cut.value = 0;
        } else if (active.value) {
            fitCards(cards);
        } else {
            showAll(cards);
            outgrown.value = false;
        }
    };
    const keepUp = (): void => {
        if (box.value !== undefined && active.value && !crowded.value) {
            changed();
            cut.value = trimCards(box.value, hiddenFinished.value > 0, tailRow());
        }
    };
    return { cut, changed, cutNow, keepUp };
};

// HOW THE LANE, ITS CARD BOX AND THE CORNER ARE DRAWN from what was read.
const useLaneLook = (
    room: Readonly<Ref<LaneRoom>>,
    { active, narrow, scrolls, scrolled }: Readonly<Record<"active" | "narrow" | "scrolls" | "scrolled", Readonly<Ref<boolean>>>>,
) => {
    // The lane itself: pinned at the grid's top padding, exactly the height left under it; not before that height is read,
    // or its first frame is a lane of no height whose corner then drops into place.
    const lane = computed((): CSSProperties | undefined =>
        active.value && room.value.height > 0
            ? {
                  top: `${room.value.top}px`,
                  height: `${room.value.height}px`,
              }
            : undefined,
    );
    const bleed = computed((): CSSProperties | undefined => (scrolls.value ? barBleed(room.value.edge) : undefined));
    // What stands in the corner, off the cards by as much as it stands off the board's foot.
    const gap = computed((): CSSProperties | undefined =>
        active.value && room.value.height > 0 ? { paddingTop: `${room.value.foot}px` } : undefined,
    );
    // Its card box: the room between its header and the corner, cutting or scrolling; no box at all on a stacked board,
    // whose lanes are one column the board scrolls.
    const cards = computed((): string => {
        if (narrow.value) {
            return `contents`;
        }
        return scrolls.value ? scrollBox(scrolled.value) : `${LANE_BOX} overflow-clip ${CLIP_MARGIN}`;
    });
    return { lane, bleed, gap, cards };
};

export const useCornerFit = ({ drawn, narrow, view, filtering, hiddenFinished, tailRow, beside }: CornerFitHost) => {
    // The board's scroller and the lane grid inside it, and Finished's card box, all from template refs.
    const scroller = ref<HTMLElement>();
    const grid = ref<HTMLElement>();
    const box = ref<HTMLElement>();
    const active = computed(() => drawn() && !narrow.value);
    // The full lane, the archive and filter matches are lists the reader scrolls: nothing is cut from them.
    const listing = computed(() => view.value.all || view.value.archive || filtering.value);
    // The lane holds more than the corner leaves it, cut or not: a tray unfolded, or a window too short (fitLane).
    const outgrown = ref(false);
    const crowded = computed(() => active.value && (listing.value || outgrown.value));
    // A LANE OFF ITS TOP SCROLLS UNTIL IT IS BACK THERE, whatever room it has by then: what shuts in it lets it down as it goes.
    // It stopped with the corner's first move until 2027-01-01, and a report scrolled to its end and shut dropped the cards and
    // the routines over it by all it had been scrolled, in one frame.
    const scrolled = ref(false);
    const scrolls = computed(() => !narrow.value && (!active.value || crowded.value || scrolled.value));
    const room = ref<LaneRoom>(NO_ROOM);
    const { read: readScroll } = useBoxScroll(box, scrolls, scrolled);
    const corner = useCornerHeight({ box, height: () => room.value.height, beside, settled: () => rested() });
    const { cut, changed, cutNow, keepUp } = useLaneCut({ box, active, listing, crowded, outgrown, lines: corner.lines, hiddenFinished, tailRow });
    const fit = (): void => {
        cutNow();
        readScroll();
    };
    const read = (): void => {
        // Not `!== undefined`: Vue empties a template ref to null, and a read put off a tick can come after that.
        if (scroller.value && grid.value) {
            const measured = roomIn(scroller.value, grid.value);
            const was = room.value;
            if (JSON.stringify(measured) !== JSON.stringify(was)) {
                room.value = measured;
                changed();
                // The lane is pinned anew from that room: cut once it has been drawn there (still before this frame
                // paints), not against where it stood. The board's fold changing its padding on the frame the corner
                // arrives left one frame of every card drawn whole and clipped below the corner.
                void nextTick(fit);
                return;
            }
        }
        fit();
    };
    const schedule = useWatchedBox(box, scroller, { read, keepUp, changed });
    const rested = (): void => {
        // What the lane keeps free at its foot can leave it short of its top with all its room back.
        if (active.value && !crowded.value && scrolled.value) {
            box.value?.scrollTo({ top: 0, behavior: lessMotion() ? `instant` : `smooth` });
        }
        schedule();
    };
    // Drawn differently (the corner come or gone, the lane scrolling or cutting, its window or fold row changed): read
    // once that render and every render it sets off have been drawn, before the frame paints, whether or not a hand is on
    // a resize handle. Not straight after it: what stands in the corner can show its insides only in a render of its own
    // (Usage left's Await reveals them when it mounts), and a corner read empty left every card drawn for a frame.
    watch(
        [active, crowded, scrolls, listing, hiddenFinished, tailRow],
        ([standing, crowds], [stood, crowdedThen]) => {
            if (standing !== stood) {
                corner.forget();
            } else if (crowds !== crowdedThen) {
                corner.moved();
            }
            changed();
            void nextTick(read);
        },
        { flush: `post` },
    );
    useLaneSlide(box, drawn, { narrow, filtering });

    // Finished's card box, by a function ref, so a v-for does not make it a list.
    const attach = (el: Element | ComponentPublicInstance | null): void => {
        box.value = el instanceof HTMLElement ? el : undefined;
    };
    const look = useLaneLook(room, { active, narrow, scrolls, scrolled });
    // Finished's fold counts the cards its window leaves out and the ones the corner left no room for; expanded, it
    // always offers the fold back, since the corner's cut is not counted while the lane scrolls.
    const earlier = computed(() => hiddenFinished.value + cut.value);
    const tailed = computed(() => (view.value.all ? hiddenFinished.value > 0 || active.value : earlier.value > 0));
    // The corner gives the scrolling lane more room (Agents.vue folds Usage left to one row).
    return { scroller, grid, active, attach, ...look, room, earlier, tailed, crowded };
};
