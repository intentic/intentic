// WHERE A PROMPT'S BUBBLE GOES TO BECOME ITS TURN'S TITLE. The two are drawn apart, the bubble in its row and the title over the
// turn, and the bubble takes the title's place and width on the way (chat.css `--chat-dock`), so that one can stand in for the
// other with nothing seen to change. How far its two sides have to go is the one thing CSS cannot ask. It depends on the
// layout and never on the scroll, so it is read when something resizes and not while the reader scrolls.

export interface Seat {
    readonly turn: HTMLElement;
    /** The bubble's row, which the way in is written on. */
    readonly dock: HTMLElement;
    /** The bubble's box in it, which keeps its place whatever is drawn in it. None for a message of only pictures. */
    readonly frame: HTMLElement | null;
    /** The title's track. */
    readonly track: HTMLElement;
    /** The title's own bubble. */
    readonly surface: HTMLElement | null;
}

const write = (element: HTMLElement, name: string, px: number): void => {
    const value = `${Math.round(px * 100) / 100}px`;
    if (element.style.getPropertyValue(name) !== value) {
        element.style.setProperty(name, value);
    }
};

/** Reads how far the bubble's left and right sides are from the title's, and how far down the turn the bubble ends. */
export const readSeat = ({ turn, dock, frame, track, surface }: Seat): void => {
    const [top, from, to] = [turn.getBoundingClientRect().top, (frame ?? dock).getBoundingClientRect(), surface?.getBoundingClientRect()];
    // Drawn nowhere (a chat stepped away from): what was read while it was on screen still holds.
    if (from.width === 0) {
        return;
    }
    write(track, `--chat-foot`, from.bottom - top);
    // An open title is as wide as all of its words, which is not what the bubble turns into.
    if (frame !== null && to !== undefined && !track.querySelector(`.chat-prompt-open`)) {
        write(dock, `--chat-dock-left`, to.left - from.left);
        write(dock, `--chat-dock-right`, from.right - to.right);
    }
};

/** Keeps a title's seat read until the returned release is called. */
export const watchSeat = (seat: Seat): (() => void) => {
    const observer = new ResizeObserver(() => readSeat(seat));
    for (const element of [seat.turn, seat.dock, seat.frame, seat.surface]) {
        if (element !== null) {
            observer.observe(element);
        }
    }
    return () => observer.disconnect();
};
