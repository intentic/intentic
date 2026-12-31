// WHERE THE DUSK IS LIT (DuskLight.vue). The Sunset skin's picture lies there with its light gone down, so a full page is
// read over something dark and even, and its lit copy comes through in one soft pool, only where what stands on it leaves
// the horizon open: the more of it is open, there and over the whole of it, the stronger. Nothing here is a state of the work.
import type { Light } from "./lastLight";

export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

const COLUMN = 24;
// How far either side of a spot counts toward how open it is: the gap between two lanes is not room for a light.
const AROUND = 200;
// The part of the picture that takes light, its horizon with the glow above and the mist under it, as shares of its height.
const BAND = { top: 0.46, bottom: 0.86 };
// Openness at which the light starts to show and at which it is full.
const FAINT = 0.12;
const FULL = 0.62;
// What a light at its brightest keeps of itself on a page covered everywhere else: a glow, with work standing round it.
const BUSY = 0.4;
// A light stays as it is until somewhere else is this much more open, or its room has grown or shrunk by this share, so
// one card coming or going never moves it.
const STAY = 0.1;
const SAME_ROOM = 0.3;
// How open a column is to count as room, and what reach the room gives: never a spotlight, never the whole window.
const ROOM = 0.35;
const REACH = { least: 420, most: 1_100 };

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const smooth = (value: number): number => value * value * (3 - 2 * value);

// Where the band stands in a window the 16:9 picture covers from its middle, as the board draws it (wallpapers.css).
const bandIn = (screen: { readonly width: number; readonly height: number }) => {
    const tall = Math.max(screen.height, (screen.width * 9) / 16);
    const top = (screen.height - tall) / 2;
    return { top: top + tall * BAND.top, bottom: top + tall * BAND.bottom };
};

// What the plates leave of `from`–`to` at `x`: how much, and the middle of it.
const openAt = (x: number, from: number, to: number, plates: readonly Box[]) => {
    const over = plates.filter((plate) => plate.left < x && plate.right > x && plate.bottom > from && plate.top < to).toSorted((a, b) => a.top - b.top);
    let at = from;
    let open = 0;
    let moment = 0;
    for (const { top, bottom } of [...over, { top: to, bottom: to }]) {
        if (top > at) {
            open += top - at;
            moment += ((top + at) / 2) * (top - at);
        }
        at = Math.max(at, Math.min(bottom, to));
    }
    return { open: open / (to - from), middle: open === 0 ? (from + to) / 2 : moment / open };
};

// How many columns stand open side by side around one of them.
const roomAround = (at: number, columns: readonly { readonly open: number }[]): number => {
    let from = at;
    let to = at;
    while (from > 0 && columns[from - 1]!.open > ROOM) {
        from--;
    }
    while (to < columns.length - 1 && columns[to + 1]!.open > ROOM) {
        to++;
    }
    return to - from + 1;
};

/** The light for a page standing at `board` in the window with `plates` on it, `now` being the one it has. */
export const lightFor = (
    board: Box,
    plates: readonly Box[],
    screen: { readonly width: number; readonly height: number },
    now?: Light,
): Light | undefined => {
    const band = bandIn(screen);
    const from = Math.max(board.top, band.top);
    const to = Math.min(board.bottom, band.bottom);
    const count = Math.floor((board.right - board.left) / COLUMN);
    if (to - from < 1 || count < 1) {
        return undefined;
    }
    const columns = Array.from({ length: count }, (_, at) => openAt(board.left + (at + 0.5) * COLUMN, from, to, plates));
    const near = Math.round(AROUND / COLUMN);
    // Averaged over what stands around it. Past the page's edge is not open, so the light keeps off the rail and the chat.
    const spots = columns.map((_, at) => {
        const around = columns.slice(Math.max(0, at - near), at + near + 1);
        const open = around.reduce((sum, column) => sum + column.open, 0);
        const middle = around.reduce((sum, column) => sum + column.middle * column.open, 0);
        return { open: open / (2 * near + 1), middle: open === 0 ? (from + to) / 2 : middle / open };
    });
    let best = 0;
    for (const [at, spot] of spots.entries()) {
        if (spot.open > spots[best]!.open + 0.001) {
            best = at;
        }
    }
    // A stretch as open from one end to the other is lit in its middle.
    let last = best;
    while (last + 1 < count && spots[last + 1]!.open > spots[best]!.open - 0.02) {
        last++;
    }
    const chosen = Math.floor((best + last) / 2);
    const overall = columns.reduce((sum, column) => sum + column.open, 0) / count;
    const strengthAt = (spot: number): number => smooth(clamp((spots[spot]!.open - FAINT) / (FULL - FAINT), 0, 1)) * (BUSY + (1 - BUSY) * overall);
    const reach = clamp(roomAround(chosen, columns) * COLUMN * 0.85, REACH.least, REACH.most);
    if (now !== undefined) {
        const held = clamp(Math.floor(now.x / COLUMN), 0, count - 1);
        if (spots[held]!.open >= spots[chosen]!.open - STAY && Math.abs(now.reach / reach - 1) < SAME_ROOM) {
            return { ...now, strength: strengthAt(held) };
        }
    }
    return { x: (chosen + 0.5) * COLUMN, y: spots[chosen]!.middle - board.top, reach, strength: strengthAt(chosen) };
};

/** `light`, worked out for one window, drawn on a picture that window's corner sits `by` pixels into. The same light where
 *  the picture is the window. */
export const lightOn = (light: Light, by: { readonly x: number; readonly y: number }): Light =>
    by.x === 0 && by.y === 0 ? light : { ...light, x: light.x + by.x, y: light.y + by.y };
