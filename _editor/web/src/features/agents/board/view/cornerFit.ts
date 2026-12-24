import { afterResize, layoutResizing } from "@intentic/ui";
import { canAnimate, FOLD_MS, lessMotion, slideFrom } from "@intentic/ui/motion";
import type { BoardView } from "./boardView";
import { boxFoot, cutCards, type LaneRoomLines, showCards, TRAY, trimCards } from "./cornerCut";
import { type ComponentPublicInstance, computed, type CSSProperties, nextTick, onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";

// FINISHED BROKERS THE CORNER. While the host stands something in the board's bottom-right corner (Agents.vue: Usage left,
// when the chat beside the board has no room for it), the Finished lane is held to exactly the board's visible height and
// pinned there, so what stands at its foot is always whole on screen and never lengthens the board: the lanes beside it
// may scroll, this column does not. What gives way is Finished's own cards: only those that fit whole above the corner
// are drawn, the rest join the lane's "N earlier" count (its header's fold). Pressing that (or opening the archive, or a
// filter listing every match) lets the lane scroll inside its own column. So does a tray unfolded past the room kept for
// it, a routine's earlier runs or a card's subagents, but on the cards already drawn: what stands above the row pressed
// stays where it is (cornerCut.ts). Scrolling, the corner still stands under the lane and is told it is `crowded`, so it
// can give the lane more room.
//
// The fit is read off the drawn cards, never estimated: every card of Finished's window is rendered, all are shown and
// measured, and the ones whose bottom falls past the lane's card box (less the tile board's "N earlier" row under them)
// are taken out, in one frame before it paints, so nothing flickers.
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
}

// A card's hover bar and drop shadow reach past its edge; the scrolling box gives them this much room inside its clip,
// and at its foot room for the last card's drop (a wallpaper's reaches ~2.25rem down, skins/wallpapers.css). The room
// above is 16px because the hover bar floats 14px over the card's top (CardHoverBar's `-top-3.5`): 12px cut its edge off.
// On the right the box reaches into the board's own padding by its scrollbar's width too (`barRoom`), so the bar stands
// beside the cards: taken out of their column, it narrowed every card on the frame the lane opened, and rewrapped them. Its
// gutter is kept whether or not a bar is drawn, or a tray that just fits widened the lane by the bar as it opened. A lane
// ending in the routines' plate, which drops no shadow, takes no room at its foot: a bar flashed for it as a tray opened.
const BLEED = `scrollbar-stable -ml-2 -mt-4 pl-2 pt-4 not-[:has(.ground-rows)]:pb-6`;
const BLEED_PX = 8;
// That room above reaches 16px up over the lane's header, which paints no ground under a wallpaper: scrolled, a card
// sliding through it drew over the header's name and chips. Once the box is scrolled at all, that band is clipped away,
// so the cards end at the header's foot; at the top it stays open, for the first card's hover bar. A clip, not a mask: a
// mask only hides the band, and as a stacking context the masked box then sat over the unraised header and took every
// press on the fold and Clear that fell in it, invisibly. A clipped-out band takes no pointer.
// The clip cuts a hover bar as it cuts a card, so the bars are pinned to it: a bar may float its 14px over the first card
// while the band is open (as far as the header leaves it: boardGrid.ts `barPin`), and stops at the header's foot
// once it is shut (CardHoverBar's `--card-bar-pin`, measured from inside the box's top padding).
// Only the first card is ever near enough the top for the open band to matter, so it alone is handed the band: the pin is
// inherited, and switching it on the box restyled every card in the lane on the frame a scroll began.
const BAR_PIN = `[--card-bar-pin:0px]`;
const OPEN_BAND = `[&_:is([data-fold-unit],[data-fit-unit]):first-child]:[--card-bar-pin:var(--card-bar-band)]`;
const SCROLLED_CLIP = `[clip-path:inset(1rem_0_0_0)]`;
// WHAT RUNS ON BELOW DISSOLVES ABOVE THE CORNER rather than being sliced at the box's foot, on the curve the chat's pinned
// prompt lets the answer go by (`.fade-foot`, chat.css). A mask and not a band of the ground's colour, since the ground
// may be a picture. Its length is what is left to scroll, up to FADE, so the last card stands clear once it is reached. A
// masked box is a stacking context (see above), so at the top its open band is shut until a card in it is pointed at or
// focused, the only time a hover bar needs it, and the header's presses stay the header's.
const FADE = `4rem`;
// What a scroll brings into view lands clear of that fade, and of the band shut at the top (SCROLLED_CLIP).
const SCROLL_CLEAR = `scroll-pt-4 scroll-pb-16`;
// Longer than FADE at any type size.
const FADE_PX = 160;
const RUNS_ON = `data-runs-on`;
const FOOT_FADE = `fade-foot`;
const BAND_ON_DEMAND = `data-runs-on:not-[:has(>*:hover,:focus-visible)]:[clip-path:inset(1rem_0_0_0)]`;
const fadeFoot = (box: HTMLElement, scrolls: boolean): void => {
    const over = scrolls ? box.scrollHeight - box.clientHeight : 0;
    box.toggleAttribute(RUNS_ON, over > 1);
    // Written only as it changes: past FADE_PX of cards below, scrolling leaves it alone.
    const left = Math.max(0, over - box.scrollTop);
    const fade = left > FADE_PX ? FADE : `min(${left}px, ${FADE})`;
    if (box.style.getPropertyValue(`--fade-foot`) !== fade) {
        box.style.setProperty(`--fade-foot`, fade);
    }
};

// How far the cut box lets its cards paint past its edge. A wallpaper's card drop reaches 2rem and more below the card
// (skins/wallpapers.css, 14px down with a 30px blur), and this was 0.75rem, which sliced that drop into a hard-edged
// band just above the corner. Past the box it falls into the corner's top padding and under the corner's opaque card.
// The same margin above lets the first card's hover bar float over the header, as it does in every other lane. Browsers
// honour the margin only when BOTH axes are `clip`, so the box clips sideways too (`overflow-clip`, not
// `overflow-y-clip`): clipped on one axis, the margin was ignored and the bar was cut off at the header's foot.
const CLIP_MARGIN = `[overflow-clip-margin:2.5rem]`;

// Where a lane pinned in the grid stands and how tall it is: the scroller's height, less the grid's padding above and below
// (`foot`, which the corner keeps above itself too, so it stands with the same air on both sides).
interface LaneRoom {
    readonly top: number;
    readonly height: number;
    readonly foot: number;
    // How far right a scrolling card box may reach past its lane, and how much of that its scrollbar leaves the cards'
    // shadows. The bar's width is read off the board's scroller, whose gutter always holds one.
    readonly reach: number;
    readonly pad: number;
}
const NO_ROOM: LaneRoom = { top: 0, height: 0, foot: 0, reach: 0, pad: 0 };
export const barRoom = (bar: number, side: number): Pick<LaneRoom, `reach` | `pad`> => {
    const reach = Math.min(BLEED_PX + bar, Math.max(side, bar));
    return { reach, pad: reach - bar };
};
const roomIn = (port: HTMLElement, lanes: HTMLElement): LaneRoom => {
    const style = getComputedStyle(lanes);
    const top = Number.parseFloat(style.paddingTop) || 0;
    const foot = Number.parseFloat(style.paddingBottom) || 0;
    const side = Number.parseFloat(style.paddingRight) || 0;
    return { top, height: Math.max(0, port.clientHeight - top - foot), foot, ...barRoom(port.offsetWidth - port.clientWidth, side) };
};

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
    watch(box, (cards, was) => {
        was?.removeEventListener(`transitionend`, scheduleChanged);
        mutated.disconnect();
        if (cards !== undefined) {
            resized.observe(cards);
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
    });
    return schedule;
};

// THE CORNER'S HEIGHT, WHOLE AND FOLDED, KEPT FROM WHEN IT LAST STOOD STILL. It folds and unfolds over FOLD_MS
// (ChatCapacityRail, capacityFold.ts) and the card box follows its edge frame by frame, so a cut read off the box on the
// way would take cards out and give them back as it passed. Which cards are drawn is decided once, against where the
// corner will stand. Never measured yet (a corner that arrived over a filter), it is read as it stands.
const POLL_MS = 60;
const useCornerHeight = (box: Readonly<Ref<HTMLElement | undefined>>, height: () => number, settled: () => void) => {
    let full: number | undefined;
    let slim: number | undefined;
    let moving: ReturnType<typeof setTimeout> | undefined;
    // An endless loop in it (a spinner) is no fold.
    const folding = (): boolean =>
        (box.value?.nextElementSibling?.getAnimations?.({ subtree: true }) ?? []).some(
            (run) => run.playState === `running` && run.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
        );
    const wait = (ms: number): void => {
        moving = setTimeout(() => {
            if (folding()) {
                wait(POLL_MS);
                return;
            }
            moving = undefined;
            settled();
        }, ms);
    };
    const settle = (): void => {
        clearTimeout(moving);
        moving = undefined;
    };
    onBeforeUnmount(settle);
    return {
        // It has just started to fold or unfold.
        moved: (): void => {
            settle();
            wait(lessMotion() ? 0 : FOLD_MS);
        },
        // Another corner, or none.
        forget: (): void => {
            settle();
            full = undefined;
            slim = undefined;
        },
        lines: (cards: HTMLElement, folded: boolean): LaneRoomLines => {
            const lane = height();
            const now = lane - boxFoot(cards);
            if (moving === undefined && folded) {
                slim = now;
            } else if (moving === undefined) {
                full = now;
            }
            return { full: lane - (full ?? now), slim: lane - (slim ?? now) };
        },
    };
};

// PINNED OR LET GO, THE LANE SLIDES THERE. The corner arriving pins Finished to the top of the board's window and its
// leaving puts the lane back in the board's scroll, so on a scrolled board either one moves the whole column. It is drawn
// at its new place at once and plays the move back as a slide the compositor runs (fold.ts, FLIP), at most a screen's
// height of it. Not when the board stacks or unstacks, which moves every lane at once.
const useLaneSlide = (box: Readonly<Ref<HTMLElement | undefined>>, corner: () => boolean, narrow: Readonly<Ref<boolean>>): void => {
    const laneOf = (): HTMLElement | null | undefined => box.value?.closest<HTMLElement>(`[data-lane]`);
    let before: number | undefined;
    watch(
        corner,
        () => {
            before = lessMotion() || narrow.value ? undefined : laneOf()?.getBoundingClientRect().top;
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

// WHETHER THE CARD BOX IS SCROLLED OFF ITS TOP, and how far what runs on below it dissolves: read on every scroll, and
// again (`read`) whenever what it holds has been fitted anew.
const useBoxScroll = (box: Readonly<Ref<HTMLElement | undefined>>, scrolls: Readonly<Ref<boolean>>) => {
    const scrolled = ref(false);
    const read = (): void => {
        scrolled.value = (box.value?.scrollTop ?? 0) > 0;
        if (box.value !== undefined) {
            fadeFoot(box.value, scrolls.value);
        }
    };
    watch(box, (el, was) => {
        was?.removeEventListener(`scroll`, read);
        el?.addEventListener(`scroll`, read, { passive: true });
        // A box just drawn is at its top, and is read with everything else on the next frame (useCornerFit's `read`). Asked
        // here, it had the whole new board laid out once more than the frame needs.
        scrolled.value = false;
    });
    onBeforeUnmount(() => box.value?.removeEventListener(`scroll`, read));
    return { scrolled, read };
};

interface LaneCutHost extends Pick<CornerFitHost, `hiddenFinished` | `tailRow`> {
    readonly box: Readonly<Ref<HTMLElement | undefined>>;
    readonly active: Readonly<Ref<boolean>>;
    readonly listing: Readonly<Ref<boolean>>;
    readonly scrolls: Readonly<Ref<boolean>>;
    // Told whether the lane holds more than the corner leaves it.
    readonly outgrown: Ref<boolean>;
    readonly lines: (cards: HTMLElement, folded: boolean) => LaneRoomLines;
}
// THE CUT ITSELF, read again only when what it was read against has changed.
const useLaneCut = ({ box, active, listing, scrolls, outgrown, lines: linesOf, hiddenFinished, tailRow }: LaneCutHost) => {
    // How many of the drawn cards are hidden for want of room.
    const cut = ref(0);
    // What the last cut was read against; undefined once anything in the box may stand otherwise.
    let cutAt: string | undefined;
    let cramped = false;
    const changed = (): void => {
        cutAt = undefined;
    };
    const showAll = (cards: HTMLElement): void => {
        showCards(cards);
        cut.value = 0;
    };
    const fitCards = (cards: HTMLElement): void => {
        const lines = linesOf(cards, scrolls.value);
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
        const fit = cutCards(cards, lines, hiddenFinished.value > 0, tailRow());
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
        if (box.value !== undefined && active.value && !scrolls.value) {
            changed();
            cut.value = trimCards(box.value, hiddenFinished.value > 0, tailRow());
        }
    };
    return { cut, changed, cutNow, keepUp };
};

// HOW THE LANE, ITS CARD BOX AND THE CORNER ARE DRAWN from what was read.
const useLaneLook = (
    room: Readonly<Ref<LaneRoom>>,
    { active, scrolls, scrolled }: { readonly active: Readonly<Ref<boolean>>; readonly scrolls: Readonly<Ref<boolean>>; readonly scrolled: Readonly<Ref<boolean>> },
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
    // The scrolling box's reach to the right (BLEED). Plain lengths on the box and not variables on the lane: a variable is
    // handed down, so writing one styled every card of the lane again.
    const bleed = computed((): CSSProperties | undefined =>
        scrolls.value ? { marginRight: `${-room.value.reach}px`, paddingRight: `${room.value.pad}px` } : undefined,
    );
    // What stands in the corner, off the cards by as much as it stands off the board's foot.
    const gap = computed((): CSSProperties | undefined => (active.value && room.value.height > 0 ? { paddingTop: `${room.value.foot}px` } : undefined));
    // Its card box: the room between its header and the corner, cutting or scrolling; else no box at all.
    const cards = computed((): string => {
        if (!active.value) {
            return `contents`;
        }
        return scrolls.value ? `flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain ${BLEED} ${SCROLL_CLEAR} ${FOOT_FADE} ${BAR_PIN} ${scrolled.value ? SCROLLED_CLIP : `${OPEN_BAND} ${BAND_ON_DEMAND}`}` : `flex min-h-0 flex-1 flex-col overflow-clip ${CLIP_MARGIN}`;
    });
    return { lane, bleed, gap, cards };
};

export const useCornerFit = ({ drawn, narrow, view, filtering, hiddenFinished, tailRow }: CornerFitHost) => {
    // The board's scroller and the lane grid inside it, and Finished's card box, all from template refs.
    const scroller = ref<HTMLElement>();
    const grid = ref<HTMLElement>();
    const box = ref<HTMLElement>();
    const active = computed(() => drawn() && !narrow.value);
    // The full lane, the archive and filter matches are lists the reader scrolls: nothing is cut from them.
    const listing = computed(() => view.value.all || view.value.archive || filtering.value);
    // The lane holds more than the corner leaves it, cut or not: a tray unfolded, or a window too short (fitLane).
    const outgrown = ref(false);
    const scrolls = computed(() => active.value && (listing.value || outgrown.value));
    const room = ref<LaneRoom>(NO_ROOM);
    const { scrolled, read: readScroll } = useBoxScroll(box, scrolls);
    const corner = useCornerHeight(
        box,
        () => room.value.height,
        () => schedule(),
    );
    const { cut, changed, cutNow, keepUp } = useLaneCut({ box, active, listing, scrolls, outgrown, lines: corner.lines, hiddenFinished, tailRow });
    const fit = (): void => {
        cutNow();
        readScroll();
    };
    const read = (): void => {
        if (scroller.value !== undefined && grid.value !== undefined) {
            const measured = roomIn(scroller.value, grid.value);
            const was = room.value;
            if ((Object.keys(measured) as (keyof LaneRoom)[]).some((side) => measured[side] !== was[side])) {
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
    // Drawn differently (the corner come or gone, the lane scrolling or cutting, its window or fold row changed): read
    // once that render and every render it sets off have been drawn, before the frame paints, whether or not a hand is on
    // a resize handle. Not straight after it: what stands in the corner can show its insides only in a render of its own
    // (Usage left's Await reveals them when it mounts), and a corner read empty left every card drawn for a frame.
    watch(
        [active, scrolls, listing, hiddenFinished, tailRow],
        ([standing, crowded], [stood, wasCrowded]) => {
            if (standing !== stood) {
                corner.forget();
            } else if (crowded !== wasCrowded) {
                corner.moved();
            }
            changed();
            void nextTick(read);
        },
        { flush: `post` },
    );
    useLaneSlide(box, drawn, narrow);

    // Finished's card box, by a function ref, so a v-for does not make it a list.
    const attach = (el: Element | ComponentPublicInstance | null): void => {
        box.value = el instanceof HTMLElement ? el : undefined;
    };
    const look = useLaneLook(room, { active, scrolls, scrolled });
    // Finished's fold counts the cards its window leaves out and the ones the corner left no room for; expanded, it
    // always offers the fold back, since the corner's cut is not counted while the lane scrolls.
    const earlier = computed(() => hiddenFinished.value + cut.value);
    const tailed = computed(() => (view.value.all ? hiddenFinished.value > 0 || active.value : earlier.value > 0));
    // The corner gives the scrolling lane more room (Agents.vue folds Usage left to one row).
    return { scroller, grid, active, attach, ...look, earlier, tailed, crowded: scrolls };
};
