import { afterResize } from "@intentic/ui";
import { computed, type InjectionKey, inject, onScopeDispose, provide, type Ref, ref, shallowRef, watch } from "vue";
import { watchLine } from "../../transcript/promptPins";

// THE CHAT HAS ONE LINE AT ITS TOP, NOT TWO (2026-12-27). The bar used to be a row over the transcript, the day a second one
// and the pinned prompt a third: 87px before a new chat's first word, 92px for as long as an answer was read. Now the bar
// lies over the transcript (barLine.css) and the message being answered stands on its line, between the chat's name and
// the presses in the corner.
//
// Whether it fits there is measured, not declared: the corner is wider under the desktop window's own buttons and with
// other people's faces in it, and the column's margins follow the pane, its reading measure and the allowance rail.
// - `beside`: the corner stands clear of the reading column. A message keeps the place it has anywhere else, a new chat's
//   first one starts on the line, and the name has what a message leaves free at its left.
// - `under`: it does not. The first message starts below the line, and one that is held is drawn on it, drawn in from the
//   corner by `inset`, the chat's name giving it the room and leaving its glyph.
//
// Only a single chat in the panel shares its line: a split's one bar stands over two transcripts, and a run's strip, a
// gate or a subagent's own head comes between it and the turns (ChatPanel.vue).

export type LineRoom = `beside` | `under`;

/** The boxes the answer is read off, from the bar's left edge, in pixels: the corner's start, and the reading column with its paddings. */
export interface LineBoxes {
    readonly corner: number;
    readonly column: { readonly left: number; readonly right: number; readonly padLeft: number; readonly padRight: number };
}

export interface LinePlace {
    readonly room: LineRoom;
    /** How far in from the column's right edge a held message ends. */
    readonly inset: number;
    /** How far from the bar's left edge the chat's name may reach. */
    readonly name: number;
    /** What a message and all beside it have, from the name's end to the text's right edge. */
    readonly free: number;
}

// A message takes at most 85% of the column (ChatMessageView), so this much of its left side is always free.
const FREE_SHARE = 0.15;
const NAME_GAP_PX = 12;
// Half a pixel of rounding is not a corner over the text.
const TOUCH_PX = 0.5;

export const placeLine = ({ corner, column }: LineBoxes): LinePlace => {
    const [start, end] = [column.left + column.padLeft, column.right - column.padRight];
    const over = column.right - corner;
    const name = Math.max(0, Math.floor(start + (end - start) * FREE_SHARE - NAME_GAP_PX));
    return {
        room: over <= TOUCH_PX ? `beside` : `under`,
        inset: Math.max(0, Math.ceil(over)),
        name,
        free: Math.max(0, Math.floor(end - name)),
    };
};

// A message has the line from when it sticks to the transcript's top edge until the next one down is further off than a
// gap, a day's row and the line's own height: between two messages the chat's name and its day do not come back for the
// moment the line stands empty, and in turns nobody's message opens they do.
const LEFT_PX = 80;

/** Whether a message has the line, from how far below the edge the topmost in view starts (`watchLine`) and whether one had it. */
export const holdsLine = (top: number, held: boolean): boolean => top <= (held ? LEFT_PX : 0);

interface Seat {
    readonly column: HTMLElement;
    readonly held: Ref<boolean>;
}

export interface BarLine {
    /** Undefined while the bar is a row of its own. */
    readonly place: Readonly<Ref<LinePlace | undefined>>;
    /** A message stands on the line. */
    readonly held: Readonly<Ref<boolean>>;
    /** The bar and its corner of presses, by the bar that draws them. */
    readonly bar: (bar: HTMLElement, corner: HTMLElement) => () => void;
    /** The reading column, by the turns drawn in it. */
    readonly seat: (column: HTMLElement) => () => void;
    /** Reads the boxes again, for what moves the column without resizing it: the rail coming or going (railRoom.ts). */
    readonly moved: () => void;
}

const BAR_LINE: InjectionKey<BarLine> = Symbol(`the chat bar's line`);

/** The line of the panel this is drawn in; none outside one, where no bar lies over the turns. */
export const useBarLine = (): BarLine | undefined => inject(BAR_LINE, undefined);

export const provideBarLine = (shares: () => boolean): BarLine => {
    const place = shallowRef<LinePlace>();
    const bar = shallowRef<{ readonly bar: HTMLElement; readonly corner: HTMLElement }>();
    const seats = shallowRef<readonly Seat[]>([]);
    const seated = computed(() => (shares() ? seats.value.at(-1) : undefined));

    const measure = (): void => {
        const [at, column] = [bar.value, seated.value?.column];
        if (at === undefined || column === undefined) {
            place.value = undefined;
            return;
        }
        const box = column.getBoundingClientRect();
        // Drawn nowhere (a chat stepped away from): what it measured while it was on screen still holds.
        if (box.width === 0) {
            return;
        }
        // Where the column comes to rest, not where it is on its way there: the rail's coming and going slides the content it
        // stands in (railRoom.ts), and a box read on the way would be kept.
        const slid = column.parentElement === null ? 0 : Number.parseFloat(getComputedStyle(column.parentElement).translate) || 0;
        const origin = at.bar.getBoundingClientRect().left;
        const { paddingLeft, paddingRight } = getComputedStyle(column);
        const next = placeLine({
            corner: at.corner.getBoundingClientRect().left - origin,
            column: {
                left: box.left - slid - origin,
                right: box.right - slid - origin,
                padLeft: Number.parseFloat(paddingLeft) || 0,
                padRight: Number.parseFloat(paddingRight) || 0,
            },
        });
        const now = place.value;
        if (now?.room !== next.room || now.inset !== next.inset || now.name !== next.name || now.free !== next.free) {
            place.value = next;
        }
    };

    // On the next frame, not in the observer's own callback: what it decides lays the transcript out anew, which inside the
    // observers' turn makes the browser drop the rest of the frame's notifications (as ChatPanel's own width). And once the
    // hand rests while a resize handle is dragged (resizeGesture.ts): read on every frame, it drew the panel and its turns
    // again on each.
    let frame = 0;
    let waits = (): void => {};
    const later = (): void => {
        if (frame === 0) {
            frame = requestAnimationFrame(() => {
                frame = 0;
                waits = afterResize(measure);
            });
        }
    };
    const sizes = typeof ResizeObserver === `undefined` ? undefined : new ResizeObserver(later);
    onScopeDispose(() => {
        sizes?.disconnect();
        cancelAnimationFrame(frame);
        waits();
    });
    // Both have just been drawn, or the panel has just split or come back to one chat: read at once, so nothing is painted
    // in the other arrangement first.
    watch([bar, seated], measure, { flush: `post` });

    const line: BarLine = {
        place,
        held: computed(() => seated.value?.held.value ?? false),
        bar: (element, corner) => {
            const mine = { bar: element, corner };
            bar.value = mine;
            sizes?.observe(element);
            sizes?.observe(corner);
            return () => {
                sizes?.unobserve(element);
                sizes?.unobserve(corner);
                if (bar.value === mine) {
                    bar.value = undefined;
                }
            };
        },
        seat: (column) => {
            const seat: Seat = { column, held: ref(false) };
            const scroller = column.closest<HTMLElement>(`.chat-scroller`);
            const unwatch = scroller === null ? undefined : watchLine(scroller, (top) => (seat.held.value = holdsLine(top, seat.held.value)));
            seats.value = [...seats.value, seat];
            sizes?.observe(column);
            return () => {
                unwatch?.();
                sizes?.unobserve(column);
                seats.value = seats.value.filter((each) => each !== seat);
            };
        },
        moved: measure,
    };
    provide(BAR_LINE, line);
    return line;
};
