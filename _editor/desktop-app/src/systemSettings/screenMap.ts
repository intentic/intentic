import type { IntenticOsDisplayPlace } from "@intentic/sandbox-contract/schemas/intentic-os";

// THE SCREENS BESIDE EACH OTHER, as ScreenMap.vue draws and drags them: where one lands that is let go of, where the pointer
// goes over from one to the next, and how big the map draws them. All of it in points, as `ic os display list` says a
// screen's place, and pure. What ic makes of it is places.blood (_hosts/ic/src/os/display): edge to edge as well, so what is
// drawn here is what comes of it.

/** A screen on the map. */
export interface Placed extends IntenticOsDisplayPlace {
    readonly name: string;
}

export interface Spot {
    readonly x: number;
    readonly y: number;
}

export type Direction = `left` | `right` | `up` | `down`;

/** How much of an edge two screens share at least, so that there is a way over (places.blood `SHARED`). */
const SHARED = 100;
/** How near its line has to be for a screen to be put in line, as a part of its own length. */
const PULL = 0.12;
/** How far an arrow key moves a screen, as a part of its own length: past the line that holds it, or it would never leave. */
const STEP = PULL + 0.01;

const overlap = (one: IntenticOsDisplayPlace, other: IntenticOsDisplayPlace): boolean =>
    one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;

/** Where a screen starts along the edge it shares with another: in line with it where that is near, and never past its end. */
const along = (start: number, long: number, other: { readonly start: number; readonly long: number }): number => {
    const least = Math.min(SHARED, long, other.long);
    const held = Math.max(other.start - long + least, Math.min(start, other.start + other.long - least));
    const lines = [other.start, other.start + other.long - long, other.start + (other.long - long) / 2];
    const nearest = lines.reduce((best, line) => (Math.abs(line - held) < Math.abs(best - held) ? line : best));
    return Math.round(Math.abs(nearest - held) <= long * PULL ? nearest : held);
};

/** Where a screen let go of at its `x` and `y` comes to stand: at the nearest edge of another that has room. */
export const landing = (moved: Placed, others: readonly Placed[]): Spot => {
    const spots = others.flatMap((other): readonly Spot[] => {
        const x = along(moved.x, moved.width, { start: other.x, long: other.width });
        const y = along(moved.y, moved.height, { start: other.y, long: other.height });
        return [
            { x: other.x - moved.width, y },
            { x: other.x + other.width, y },
            { x, y: other.y - moved.height },
            { x, y: other.y + other.height },
        ];
    });
    const far = (spot: Spot): number => Math.hypot(spot.x - moved.x, spot.y - moved.y);
    const free = spots.filter((spot) => !others.some((other) => overlap({ ...moved, ...spot }, other)));
    return free.reduce((best, spot) => (far(spot) < far(best) ? spot : best), free[0] ?? { x: moved.x, y: moved.y });
};

/** Where an arrow key takes a screen: along the edge it is at, and at the end of that, or across it, to the others' other
 *  side. */
export const nudged = (screen: Placed, others: readonly Placed[], direction: Direction): Spot => {
    const sideways = direction === `left` || direction === `right`;
    const back = direction === `left` || direction === `up` ? -1 : 1;
    const step = back * Math.ceil((sideways ? screen.width : screen.height) * STEP);
    const moved = sideways ? { ...screen, x: screen.x + step } : { ...screen, y: screen.y + step };
    const near = landing(moved, others);
    const goes = (spot: Spot): boolean => (sideways ? spot.x - screen.x : spot.y - screen.y) * back > 0;
    if (goes(near)) {
        return near;
    }
    const all = boundsOf(others);
    const far = {
        left: { x: all.x - screen.width },
        right: { x: all.x + all.width },
        up: { y: all.y - screen.height },
        down: { y: all.y + all.height },
    }[direction];
    const over = landing({ ...screen, ...far }, others);
    return goes(over) ? over : { x: screen.x, y: screen.y };
};

export const boundsOf = (places: readonly IntenticOsDisplayPlace[]): IntenticOsDisplayPlace => {
    const x = Math.min(...places.map((place) => place.x));
    const y = Math.min(...places.map((place) => place.y));
    return {
        x,
        y,
        width: Math.max(...places.map((place) => place.x + place.width)) - x,
        height: Math.max(...places.map((place) => place.y + place.height)) - y,
    };
};

/** An edge two screens share, which is where the pointer goes over. It is 0 wide or 0 high. */
export interface Crossing extends IntenticOsDisplayPlace {
    /** The two screens. */
    readonly between: string;
}

export const crossings = (places: readonly Placed[]): readonly Crossing[] =>
    places.flatMap((one, at) =>
        places.slice(at + 1).flatMap((other): readonly Crossing[] => {
            const left = Math.max(one.x, other.x);
            const top = Math.max(one.y, other.y);
            const width = Math.min(one.x + one.width, other.x + other.width) - left;
            const height = Math.min(one.y + one.height, other.y + other.height) - top;
            return (width === 0 && height > 0) || (height === 0 && width > 0)
                ? [{ between: `${one.name} ${other.name}`, x: left, y: top, width, height }]
                : [];
        }),
    );

/** How long a screen's longest side is drawn at most, in pixels. */
const LONGEST = 200;
/** Room round the screens to drag one to, as a part of the largest. */
const ROUND = 0.25;

/** How many of the map's pixels a point takes. */
export const mapScale = (places: readonly IntenticOsDisplayPlace[], room: { readonly width: number; readonly height: number }): number => {
    const all = boundsOf(places);
    const wide = Math.max(...places.map((place) => place.width));
    const high = Math.max(...places.map((place) => place.height));
    return Math.min(room.width / (all.width + wide * ROUND), room.height / (all.height + high * ROUND), LONGEST / Math.max(wide, high));
};
