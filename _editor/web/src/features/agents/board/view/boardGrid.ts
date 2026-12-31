import { type IconName, useNarrow } from "@intentic/ui";
import { computed, nextTick, type Ref, ref, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import type { BoardView, ViewEvent } from "./boardView";
import { LANE_ORDER } from "./laneGroups";
import type { LaneContent } from "./phoneLanes";

// The board's own width, measured (useNarrow): a container query's `container-type` would contain the fixed drag ghost.
// THREE SHAPES BY WIDTH. Under 48rem the lanes stack. From there to 56rem (a tablet, a narrow window) three columns would
// leave a card under 260px, where its title gives way to the standing beside it; so the board is two columns there: the
// lanes about work in flight (Attention over Active, both short) share the first, and Finished, the long ledger, has the
// second. Reading order is the same in all shapes: Attention, Active, Finished. Until 2026-11-23 two columns held to 72rem,
// set when a live card's title was 14px; at the chat's 12px a 270px card wraps its title to two readable lines, and a
// 1600px screen beside the docked chat was left with two wide columns and a third of the board empty.
const NARROW_BOARD_REM = 48;
const PAIRED_BOARD_REM = 56;
// From here three columns give each lane some 330px, enough for a card's title on two lines beside its standing: reshaping
// a board this wide would only stretch the cards (two columns of 500px put a card's time far from its title), so a roomy
// board keeps its three lanes whatever they hold. 66rem is a 1600px screen beside the chat at its default width; it was
// 90rem until 2026-11-23, which kept that screen in two columns whenever a lane was empty (pinned in boardGrid.test.ts).
export const ROOMY_BOARD_REM = 66;

// HOW MUCH OF A CARD FITS, read off the same measured width. Beside a chat stretched wide the stacked board narrowed to a
// sliver (until 2026-12-15 the chat could take 95% of the window; now it stops where the page keeps a pane, useLayout's
// maxChatWidth, and covers the page past that), and the row card's corner, which never wraps, left its title a few letters
// ("Re…") or none at all; a larger text size or a narrow window still narrows the board that far. So under 20rem a card sheds what it carries and keeps what a
// squeezed board is scanned for: which agent, whether it needs the reader, how far it got, and when.
// - full:    the card as it is.
// - compact: the title takes the card's width; the "when", the stamps and the standing share the line under it; then the
//            failure's one line and the one press the card asks for (Land, Resolve). The facts line goes.
// - mini:    the progress ring with the "when" beside it, the title under them, the standing's word last.
// - tile:    a column of rings, as the rail draws sandboxes: the ring, a dot while it asks for the reader, the "when" while
//            it fits. The title is the hover.
export type CardFit = `full` | `compact` | `mini` | `tile`;
// 20rem keeps a phone (360px and up) on the full card; 12rem is where the standing and the "when" stop fitting on one
// line under a title; under 7rem a title would break every few letters, so the card is its ring alone.
const COMPACT_BOARD_REM = 20;
const MINI_BOARD_REM = 12;
const TILE_BOARD_REM = 7;

const cardFit = (underCompact: boolean, underMini: boolean, underTile: boolean): CardFit => {
    if (underTile) {
        return `tile`;
    }
    if (underMini) {
        return `mini`;
    }
    return underCompact ? `compact` : `full`;
};

// A tile board's lane headers, which have no room for a name: the lane's glyph, its name in the hover (AgentsView).
export const LANE_GLYPH = { attention: `exclamation-circle`, active: `bolt`, finished: `check-circle` } satisfies Record<FleetLane, IconName>;

// HOW FAR UP A HOVERED CARD'S BAR MAY RIDE (CardHoverBar) before it stops, so a card scrolled part way out keeps it whole.
// `--card-bar-pin` is the foot of a pinned lane header on the stacked board. A lane that scrolls by itself overrides it at
// its own clip instead (laneBox.ts BAR_PIN), since that lane's header stands outside its scrollport.
// `--card-bar-band` is the same for the first card of a lane that scrolls by itself, at its top (cornerFit.ts): 14px over
// a header that paints nothing (`papered`, a wallpaper behind the board), none over one that does.
export const barPin = (papered: boolean): string => `[--card-bar-pin:var(--lane-head)] ${papered ? `[--card-bar-band:-0.875rem]` : `[--card-bar-band:0px]`}`;

// THE LANE'S HEAD, by fit: how tall it stands (LaneHeader), which is also where whatever pins under one stops (`barPin`, the
// selection's dock), and how far in its name starts, on the first card's ring.
export const LANE_HEAD = { full: `[--lane-head:2.75rem]`, compact: `[--lane-head:2rem]`, mini: `[--lane-head:2rem]`, tile: `[--lane-head:2rem]` } satisfies Record<CardFit, string>;
export const LANE_INSET = { full: `px-4`, compact: `px-3`, mini: `px-1`, tile: `px-1` } satisfies Record<CardFit, string>;

// The stacked lanes' padding above and below, by fit; lanes in columns have their own (`COLUMNS`).
const STACKED_PAD = { full: `py-3.5 sm:py-4`, compact: `py-3`, mini: `py-2`, tile: `py-2` } satisfies Record<CardFit, string>;

// THE BOARD'S SIDES ARE EQUAL, and the header's are the lanes' own: its first control starts where the first lane's cards
// do and its last ends where the last lane's do. A mini or tile board spends its few pixels on the cards rather than on
// its sides. Lanes in columns take theirs from the board's width instead (`LANE_SIDES`), and the header with them.
// `gutter`: a stacked board off a phone scrolls as one page, so it and the header keep a scrollbar's gutter (PAGE_GUTTER) at
// BOTH edges, and the padding is less by the bar, as in a conversation (Conversation.vue). Until 2026-12-30 the gutter was
// on the right alone, on every board but a phone's, and the cards stood 10px further from the right edge than the left.
export const PAGE_GUTTER = `[scrollbar-gutter:stable_both-edges]`;
const SIDES = { full: `px-3.5 sm:px-4`, compact: `px-3`, mini: `px-2`, tile: `px-1.5` } satisfies Record<CardFit, string>;
const GUTTER_SIDES = { full: `px-[calc(1rem-6px)]`, compact: `px-[calc(0.75rem-6px)]`, mini: `px-1`, tile: `px-0.5` } satisfies Record<CardFit, string>;
export const boardSides = (fit: CardFit, gutter: boolean): string => (gutter ? GUTTER_SIDES : SIDES)[fit];

// The same sides as margins, for what is pinned over the stacked lanes at the cards' width (SelectionDock).
const INSET = { full: `mx-3.5 sm:mx-4`, compact: `mx-3`, mini: `mx-2`, tile: `mx-1.5` } satisfies Record<CardFit, string>;
const GUTTER_INSET = { full: `mx-[calc(1rem-6px)]`, compact: `mx-[calc(0.75rem-6px)]`, mini: `mx-1`, tile: `mx-0.5` } satisfies Record<CardFit, string>;
export const boardInset = (fit: CardFit, gutter: boolean): string => (gutter ? GUTTER_INSET : INSET)[fit];

// AND BY WHAT THE LANE_ORDER HOLD. On a wide board an empty lane still took a third of it for one sentence, while the lane
// with something to read cut its titles short beside it. So an empty lane gives its column away and says its sentence
// on its header's line:
// - paired:  Attention or Active empty: the two share the first column, Finished has the second.
// - tucked:  Finished empty: Attention has the first column, Active the second with Finished's line under it.
// - ledger:  only one lane holds anything: the empty two share a line on top and that lane spans the board under them,
//            its cards in two columns.
// A board with nothing in any lane keeps its width's layout, each lane saying what will land in it, and so does a roomy
// one (ROOMY_BOARD_REM), whose three columns are not cramped by anything.
export type BoardLayout = `stacked` | `three` | `paired` | `tucked` | `ledger`;

// Which lanes have nothing to draw (phoneLanes' content is not `rows`: no cards, runs, held wakes or launches).
export type QuietLanes = Readonly<Record<FleetLane, boolean>>;

export const LOUD = { attention: false, active: false, finished: false } satisfies QuietLanes;

export interface LaneLayout {
    readonly kind: BoardLayout;
    // The ledger's one lane with anything in it.
    readonly wide?: FleetLane;
}

export const boardLayout = (narrow: boolean, underThree: boolean, quiet: QuietLanes, steady = false): LaneLayout => {
    if (narrow) {
        return { kind: `stacked` };
    }
    if (steady) {
        return { kind: `three` };
    }
    const full = LANE_ORDER.filter((lane) => !quiet[lane]);
    if (full.length === 1) {
        return { kind: `ledger`, wide: full[0] };
    }
    if (full.length === 2) {
        return { kind: quiet.finished ? `tucked` : `paired` };
    }
    return { kind: underThree ? `paired` : `three` };
};

// Where each lane sits in the paired shape: Finished spans both rows of the second column, so the first column's rows
// size to Attention and Active alone. The two split the board's height by what they hold (`SHARED`): each row grows from
// nothing toward its lane's own height, both at one pace, so a short lane is whole and the long one beside it scrolls in
// the rest, and neither title ever leaves. The lane spanning both reaches into a third row, which takes what they leave: a
// lane that spans only rows sized by content would stretch them to its own. Its gap over that row is given back (`-mb-*`).
// The tucked and ledger layouts are the same grid with other cells.
const PLACE = {
    paired: {
        attention: `col-start-1 row-start-1`,
        active: `col-start-1 row-start-2 -mb-6`,
        finished: `col-start-2 row-span-3 row-start-1`,
    },
    tucked: { attention: `col-start-1 row-span-3 row-start-1`, active: `col-start-2 row-start-1`, finished: `col-start-2 row-start-2` },
} satisfies Record<string, Record<FleetLane, string>>;

// The ledger by its wide lane: the other two on the first row in reading order, the wide one spanning the second.
const LEDGER_PLACE = {
    attention: { attention: `col-span-2 row-start-2`, active: `col-start-1 row-start-1`, finished: `col-start-2 row-start-1` },
    active: { attention: `col-start-1 row-start-1`, active: `col-span-2 row-start-2`, finished: `col-start-2 row-start-1` },
    finished: { attention: `col-start-1 row-start-1`, active: `col-start-2 row-start-1`, finished: `col-span-2 row-start-2` },
} satisfies Record<FleetLane, Record<FleetLane, string>>;

const SHARED = `grid-rows-[minmax(0,max-content)_minmax(0,max-content)_minmax(0,1fr)]`;
// THE GAP BETWEEN LANES IS A SHARE OF THE BOARD, never of the window: 3% of its width, a tenth of a lane where three stand. It
// is the same share for two lanes, so it stays put as an emptied lane gives its column away, and it follows the board as the
// chat's edge is dragged. Until 2026-12-31 it was 36px on every board of a wide window: an eighth of a lane beside the docked
// chat, loose where the cards were short of width, and a twentieth with the chat folded away, where wide lanes ran together.
// Its ends answer to what does not grow with the board:
// - never under 1.75 of the cards' gap (`gap-4`): columns read as columns only where the gap between them is plainly wider
//   than the one between cards. At 24px beside cards 18px apart the board was one grid of some twenty boxes (2026-12-27).
// - never over 4.5rem, past which the lanes of a 4K board drift apart.
// The board's sides are two thirds of it. Percentages, not container units, which would need a `container-type` over the
// cards; the browser answers `column-gap` with that share and not its pixels, so laneBox.ts reads the gap off the columns.
export const LANE_GAP = `gap-x-[clamp(1.75rem,3.1%,4.5rem)]`;
export const LANE_SIDES = `px-[clamp(1.125rem,2%,3rem)]`;
const COLUMNS = `${LANE_GAP} pt-5 pb-6`;
// DOWN A LANE THE GAPS STEP UP WITH WHAT THEY PART: cards of a group (`gap-4`), groups of a lane (`gap-6`, AgentsView), lanes:
// these, under the lane's own foot (`pb-2.5`) and over its header. A mini or tile board has no pixels for the last two.
// Beside each other the lanes are as tall as the board, each scrolling in its own box (laneBox.ts).
const GRID = {
    three: `grid-cols-3 grid-rows-[minmax(0,1fr)] ${COLUMNS}`,
    paired: `grid-cols-2 ${SHARED} gap-y-6 ${COLUMNS}`,
    tucked: `grid-cols-2 grid-rows-[minmax(0,max-content)_auto_minmax(0,1fr)] gap-y-6 ${COLUMNS}`,
    ledger: `grid-cols-2 grid-rows-[auto_minmax(0,1fr)] gap-y-2 ${COLUMNS}`,
} satisfies Record<Exclude<BoardLayout, "stacked">, string>;
const STACKED = {
    full: `${STACKED_PAD.full} content-start gap-y-6`,
    compact: `${STACKED_PAD.compact} content-start gap-y-6`,
    mini: `${STACKED_PAD.mini} content-start gap-y-3`,
    tile: `${STACKED_PAD.tile} content-start gap-y-2.5`,
} satisfies Record<CardFit, string>;

export interface BoardGridHost {
    readonly board: Ref<HTMLElement | undefined>;
    readonly view: Readonly<Ref<BoardView>>;
    readonly move: (event: ViewEvent) => void;
    // What each lane holds (phoneLanes.ts), and whether it says its empty line.
    readonly content: (lane: FleetLane) => LaneContent;
    readonly saysEmpty: (lane: FleetLane) => boolean;
    // A query empties lanes keystroke by keystroke, and the board must not reshape under the cursor, so while one is typed
    // the layout keeps the emptiness it last read at rest. A first run and an unread roster have no lanes to judge yet,
    // so they keep the width's layout.
    readonly filtering: Readonly<Ref<boolean>>;
    readonly first: Readonly<Ref<boolean>>;
    readonly waiting: Readonly<Ref<boolean>>;
    readonly dragging: Readonly<Ref<boolean>>;
    // Something stands in the board's bottom-right corner, at Finished's foot (cornerFit.ts): the board keeps its width's
    // layout whatever the lanes hold, so Finished keeps the right-hand column that corner needs.
    readonly anchored: Readonly<Ref<boolean>>;
}

// One mounted board's lane grid at its measured width, and the Finished fold that keeps the reader where the lane starts.
export const useBoardGrid = ({ board, view, move, content, saysEmpty, filtering, first, waiting, dragging, anchored }: BoardGridHost) => {
    const narrow = useNarrow(board, NARROW_BOARD_REM);
    const underThree = useNarrow(board, PAIRED_BOARD_REM);
    const underRoomy = useNarrow(board, ROOMY_BOARD_REM);
    const underCompact = useNarrow(board, COMPACT_BOARD_REM);
    const underMini = useNarrow(board, MINI_BOARD_REM);
    const underTile = useNarrow(board, TILE_BOARD_REM);
    const fit = computed<CardFit>(() => cardFit(underCompact.value, underMini.value, underTile.value));
    const quiet = computed<QuietLanes>(() => ({
        attention: content(`attention`) !== `rows`,
        active: content(`active`) !== `rows`,
        finished: content(`finished`) !== `rows`,
    }));
    // The emptiness the layout is read from: the live one, or the last one seen before a query started.
    const judged = ref<QuietLanes>(LOUD);
    watch(
        [quiet, filtering, first, waiting],
        () => {
            if (first.value || waiting.value) {
                judged.value = LOUD;
            } else if (!filtering.value) {
                judged.value = quiet.value;
            }
        },
        { immediate: true },
    );
    // Whether the board keeps three columns whatever its lanes hold: a roomy one, and an anchored one as soon as it has the
    // width for three.
    const steady = computed(() => !(anchored.value ? underThree.value : underRoomy.value));
    const layout = computed(() => boardLayout(narrow.value, underThree.value, anchored.value ? LOUD : judged.value, steady.value));
    const kind = computed(() => layout.value.kind);
    // The layouts that place their lanes by hand.
    const placed = computed(() => kind.value !== `stacked` && kind.value !== `three`);
    const laneGrid = computed(() => (kind.value === `stacked` ? STACKED[fit.value] : GRID[kind.value]));
    // A lane's cell, in the layouts that place lanes by hand.
    const placeOf = (lane: FleetLane): string => {
        const { kind: at, wide } = layout.value;
        if (at === `ledger` && wide !== undefined) {
            return LEDGER_PLACE[wide][lane];
        }
        return at === `paired` || at === `tucked` ? PLACE[at][lane] : ``;
    };
    // The lanes standing over this one in its column, whose cards push it down as they are drawn (boardOpening.ts).
    const above = (lane: FleetLane): readonly FleetLane[] => {
        if (kind.value === `stacked`) {
            return LANE_ORDER.slice(0, LANE_ORDER.indexOf(lane));
        }
        if (kind.value === `paired` && lane === `active`) {
            return [`attention`];
        }
        return kind.value === `tucked` && lane === `finished` ? [`active`] : [];
    };
    // The ledger's wide lane spans the board, so its cards take two columns of it rather than one line each.
    const spans = (lane: FleetLane): boolean => layout.value.kind === `ledger` && layout.value.wide === lane;
    // An empty lane in a layout that gave its column away says so on its header's line, not on a line of its own; while a
    // card is in hand it keeps the full line, so the lane stays a target worth aiming at.
    const sayInHeader = (lane: FleetLane): boolean => placed.value && !dragging.value && !first.value && saysEmpty(lane);
    // Folding Finished shrinks a stacked board under the reader, and from its tail that drops them far below the lane; its
    // header is brought back to the top instead, so the fold lands where the lane starts. In a column of its own the title
    // never left, and the lane's box starts over.
    const toggleFinished = async (): Promise<void> => {
        const folding = view.value.all;
        move({ kind: `expand` });
        if (!folding) {
            return;
        }
        await nextTick();
        const lane = board.value?.querySelector<HTMLElement>(`[data-lane="finished"]`);
        lane?.querySelector(`[data-lane-box]`)?.scrollTo({ top: 0 });
        // What scrolls is the page under the bar, or on a phone the board, bar and all, whose page runs off its top.
        const tops = [lane?.closest(`[data-board-page]`), board.value].map((port) => port?.getBoundingClientRect().top ?? 0);
        if (lane && lane.getBoundingClientRect().top < Math.max(...tops)) {
            lane.scrollIntoView({ block: `start` });
        }
    };
    return { narrow, fit, placed, laneGrid, placeOf, above, spans, sayInHeader, toggleFinished };
};
