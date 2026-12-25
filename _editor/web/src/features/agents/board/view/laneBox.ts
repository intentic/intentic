import { type ComponentPublicInstance, computed, type CSSProperties, onBeforeUnmount, type Ref, ref, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";

// EVERY LANE SCROLLS BY ITSELF, UNDER A TITLE THAT STAYS. Beside each other, the lanes are as tall as the board and the
// board does not move: a lane's cards run on under its own title, in a box of their own. Until 2026-12-25 the board
// scrolled as one page with Finished alone pinned beside it, so the lane least in need of the reader was the one always in
// sight, Attention left the screen as they read down Active, and under a wallpaper the other titles left with it. Stacked
// (a narrow board, a phone), the lanes are one column and the page scrolls, as any page does.

// A card's hover bar and drop shadow reach past its edge; the scrolling box gives them this much room inside its clip,
// and at its foot room for the last card's drop (a wallpaper's reaches ~2.25rem down, skins/wallpapers.css). The room
// above is 16px because the hover bar floats 14px over the card's top (CardHoverBar's `-top-3.5`): 12px cut its edge off.
// On the right the box reaches into the board's own padding by its scrollbar's width too (`barRoom`), so the bar stands
// beside the cards: taken out of their column, it narrowed every card on the frame the lane opened, and rewrapped them. Its
// gutter is kept whether or not a bar is drawn, or a tray that just fits widened the lane by the bar as it opened; the bar
// itself is a whisper until the lane is pointed at, or three of them ruled the board into columns. A lane
// ending in the routines' plate, which drops no shadow, takes no room at its foot: a bar flashed for it as a tray opened.
const BLEED = `ui-softscroll -ml-2 -mt-4 pl-2 pt-4 not-[:has(.ground-rows)]:pb-6`;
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

// Where a lane pinned in the grid stands and how tall it is: the scroller's height, less the grid's padding above and below
// (`foot`, which the corner keeps above itself too, so it stands with the same air on both sides).
export interface LaneRoom {
    readonly top: number;
    readonly height: number;
    readonly foot: number;
    // How far a scrolling card box may reach right: of the last lane, into the board's padding, and of one with a lane
    // beside it, into the gap between them, short of what that lane's own box reaches back.
    readonly edge: BarRoom;
    readonly inner: BarRoom;
}
// How far right a box reaches past its lane, and how much of that its scrollbar leaves the cards' shadows. The bar's
// width is read off the board's scroller, whose gutter always holds one.
export interface BarRoom {
    readonly reach: number;
    readonly pad: number;
}
const NO_BAR: BarRoom = { reach: 0, pad: 0 };
export const NO_ROOM: LaneRoom = { top: 0, height: 0, foot: 0, edge: NO_BAR, inner: NO_BAR };
const barRoom = (bar: number, side: number): BarRoom => {
    const reach = Math.min(BLEED_PX + bar, Math.max(side, bar));
    return { reach, pad: reach - bar };
};
export const roomIn = (port: HTMLElement, lanes: HTMLElement): LaneRoom => {
    const style = getComputedStyle(lanes);
    const top = Number.parseFloat(style.paddingTop) || 0;
    const foot = Number.parseFloat(style.paddingBottom) || 0;
    const side = Number.parseFloat(style.paddingRight) || 0;
    const gap = Number.parseFloat(style.columnGap) || 0;
    const bar = port.offsetWidth - port.clientWidth;
    return { top, height: Math.max(0, port.clientHeight - top - foot), foot, edge: barRoom(bar, side), inner: barRoom(bar, gap - BLEED_PX) };
};

// The box a lane's cards stand in, under its title: the height the title leaves. Never sized by the cards (`flex-1`, not
// `flex-auto`): on the frame they arrive, all of them drawn, they would press on the corner standing under Finished's, and
// the cut read then counts room there is not (cornerHeight.ts).
export const LANE_BOX = `flex min-h-0 flex-1 flex-col`;

// How a box that scrolls is drawn: `scrolled` once it is off its top. What is left of a wheel at its end is not handed to
// the page behind, which has nothing to scroll.
export const scrollBox = (scrolled: boolean): string =>
    `${LANE_BOX} overflow-y-auto overscroll-contain ${BLEED} ${SCROLL_CLEAR} ${FOOT_FADE} ${BAR_PIN} ${scrolled ? SCROLLED_CLIP : `${OPEN_BAND} ${BAND_ON_DEMAND}`}`;

// The scrolling box's reach to the right (BLEED). Plain lengths on the box and not variables on the lane: a variable is
// handed down, so writing one styled every card of the lane again.
export const barBleed = ({ reach, pad }: BarRoom): CSSProperties => ({ marginRight: `${-reach}px`, paddingRight: `${pad}px` });

// WHETHER THE CARD BOX IS SCROLLED OFF ITS TOP, and how far what runs on below it dissolves: read on every scroll, and
// again (`read`) whenever what it holds has been fitted anew.
export const useBoxScroll = (box: Readonly<Ref<HTMLElement | undefined>>, scrolls: Readonly<Ref<boolean>>) => {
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

export interface LaneBoxHost {
    // The board is stacked: its lanes have no box of their own.
    readonly narrow: Readonly<Ref<boolean>>;
    readonly room: Readonly<Ref<LaneRoom>>;
}

export interface LaneBox {
    readonly attach: (el: Element | ComponentPublicInstance | null) => void;
    readonly look: Readonly<Ref<string>>;
    readonly bleed: Readonly<Ref<CSSProperties | undefined>>;
}

/** One lane's own scrolling box; Finished's is cornerFit.ts's, which also cuts it to what stands at its foot. */
const useLaneBox = ({ narrow, room }: LaneBoxHost): LaneBox => {
    const box = ref<HTMLElement>();
    const scrolls = computed(() => !narrow.value);
    const { scrolled, read } = useBoxScroll(box, scrolls);
    // What runs on below the foot changes with the box's size and with what it holds; read once a frame at most.
    let frame = 0;
    const schedule = (): void => {
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            read();
        });
    };
    const resized = new ResizeObserver(schedule);
    const filled = new MutationObserver(schedule);
    watch(box, (el) => {
        resized.disconnect();
        filled.disconnect();
        if (el !== undefined) {
            resized.observe(el);
            filled.observe(el, { childList: true, subtree: true });
        }
    });
    watch(narrow, schedule, { flush: `post` });
    onBeforeUnmount(() => {
        cancelAnimationFrame(frame);
        resized.disconnect();
        filled.disconnect();
    });
    return {
        attach: (el) => {
            box.value = el instanceof HTMLElement ? el : undefined;
        },
        look: computed(() => (narrow.value ? `contents` : scrollBox(scrolled.value))),
        bleed: computed(() => (narrow.value ? undefined : barBleed(room.value.inner))),
    };
};

/** The box each lane's cards stand in, by lane: Finished's handed in, the others' their own. */
export const useLaneBoxes = (host: LaneBoxHost, finished: LaneBox): Readonly<Record<FleetLane, LaneBox>> => ({
    attention: useLaneBox(host),
    active: useLaneBox(host),
    finished,
});

/** What of a board a reader can have scrolled: the page it is while its lanes are stacked, and each lane's own box. */
export const scrollersIn = (board: HTMLElement | undefined): readonly HTMLElement[] =>
    board === undefined ? [] : [board, ...board.querySelectorAll<HTMLElement>(`[data-board-page], [data-lane-box]`)];
