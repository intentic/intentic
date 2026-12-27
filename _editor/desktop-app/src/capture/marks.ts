import type { Area, Point, Size } from "./area";

// WHAT IS DRAWN ON A PICTURE, in its own pixels: as data until the picture is packed, so that every stroke can be moved,
// taken off or gone on with later. Drawn by the same code on the screen and into the picture.

export const COLOURS = [`#f04438`, `#f5b83d`, `#3fb768`, `#3e8ef7`, `#ffffff`] as const;
export type Colour = (typeof COLOURS)[number];

export type Mark = { readonly colour: Colour } & (
    | { readonly kind: `arrow`; readonly from: Point; readonly to: Point }
    | { readonly kind: `box`; readonly area: Area }
    | { readonly kind: `pen` | `highlight`; readonly points: readonly Point[] }
    | { readonly kind: `text`; readonly at: Point; readonly words: string }
    | { readonly kind: `step`; readonly at: Point; readonly nth: number }
    | { readonly kind: `hide`; readonly area: Area }
);
export type MarkKind = Mark[`kind`];

/** The tools, in the order they stand in, each with its key. */
export const TOOLS = [
    { kind: `arrow`, key: `a` },
    { kind: `box`, key: `r` },
    { kind: `pen`, key: `p` },
    { kind: `highlight`, key: `h` },
    { kind: `text`, key: `t` },
    { kind: `step`, key: `n` },
    { kind: `hide`, key: `b` },
] as const satisfies readonly { kind: MarkKind; key: string }[];

/** How thick a line is on a picture drawn at `dense` pixels to one of the screen's. */
const LINE = 3.5;
const FONT = 20;
const STEP = 13;
/** The page's own face, which its field is typed in too. */
const fontOf = (weight: number, pixels: number): string => `${weight} ${pixels}px ${getComputedStyle(document.body).fontFamily}`;
export const LEADING = 1.25;
export const FONT_SIZE = FONT;

const between = (from: Point, to: Point): number => Math.hypot(to.x - from.x, to.y - from.y);

/** How far `at` is from the line between two points. */
const offLine = (at: Point, from: Point, to: Point): number => {
    const length = between(from, to) ** 2;
    if (length === 0) {
        return between(at, from);
    }
    const along = Math.min(1, Math.max(0, ((at.x - from.x) * (to.x - from.x) + (at.y - from.y) * (to.y - from.y)) / length));
    return between(at, { x: from.x + along * (to.x - from.x), y: from.y + along * (to.y - from.y) });
};

/** About the size of `words` as drawn: as wide as most words are. */
const sizeOf = (words: string, dense: number): Size => {
    const lines = words.split(`\n`);
    const width = Math.max(...lines.map((line) => line.length * FONT * 0.54 * dense));
    return [width, lines.length * FONT * LEADING * dense];
};

/** The box round a mark. Pure. */
export const boundsOf = (mark: Mark, dense: number): Area => {
    const round = (points: readonly Point[], room: number): Area => {
        const [xs, ys] = [points.map((point) => point.x), points.map((point) => point.y)];
        const [x, y] = [Math.min(...xs) - room, Math.min(...ys) - room];
        return { x, y, width: Math.max(...xs) + room - x, height: Math.max(...ys) + room - y };
    };
    switch (mark.kind) {
        case `arrow`:
            return round([mark.from, mark.to], 8 * dense);
        case `pen`:
            return round(mark.points, 4 * dense);
        case `highlight`:
            return round(mark.points, 11 * dense);
        case `step`:
            return round([mark.at], STEP * dense);
        case `text`: {
            const [width, height] = sizeOf(mark.words, dense);
            return { x: mark.at.x, y: mark.at.y, width, height };
        }
        default:
            return mark.area;
    }
};

const isOn = (mark: Mark, at: Point, dense: number): boolean => {
    const reach = 9 * dense;
    const inside = (area: Area): boolean =>
        at.x >= area.x - reach && at.y >= area.y - reach && at.x <= area.x + area.width + reach && at.y <= area.y + area.height + reach;
    switch (mark.kind) {
        case `arrow`:
            return offLine(at, mark.from, mark.to) <= reach;
        case `pen`:
        case `highlight`:
            return mark.points.some((point, nth) => offLine(at, point, mark.points[nth + 1] ?? point) <= reach);
        case `box`: {
            // Its line, not what it is drawn round, which is there to be drawn on.
            const { x, y, width, height } = mark.area;
            const deep = at.x > x + reach && at.y > y + reach && at.x < x + width - reach && at.y < y + height - reach;
            return inside(mark.area) && !deep;
        }
        default:
            return inside(boundsOf(mark, dense));
    }
};

/** The topmost mark at a point, by its place among them; -1 where there is none. Pure. */
export const markAt = (marks: readonly Mark[], at: Point, dense: number): number => marks.findLastIndex((mark) => isOn(mark, at, dense));

/** Pure. */
export const shifted = (mark: Mark, by: Point): Mark => {
    const to = (point: Point): Point => ({ x: point.x + by.x, y: point.y + by.y });
    switch (mark.kind) {
        case `arrow`:
            return { ...mark, from: to(mark.from), to: to(mark.to) };
        case `pen`:
        case `highlight`:
            return { ...mark, points: mark.points.map(to) };
        case `text`:
        case `step`:
            return { ...mark, at: to(mark.at) };
        default:
            return { ...mark, area: { ...mark.area, ...to(mark.area) } };
    }
};

/** The steps count on by themselves, and close up where one is taken off. Pure. */
export const counted = (marks: readonly Mark[]): Mark[] => {
    let nth = 0;
    return marks.map((mark) => (mark.kind === `step` ? { ...mark, nth: ++nth } : mark));
};

/** What was drawn before, or nothing where that does not read as marks. Pure. */
export const readMarks = (said: string): Mark[] => {
    try {
        const marks: unknown = JSON.parse(said);
        return Array.isArray(marks) ? (marks as Mark[]) : [];
    } catch {
        return [];
    }
};

/* WHAT HAS BEEN DONE, to be undone. */

export interface History {
    readonly past: readonly (readonly Mark[])[];
    readonly now: readonly Mark[];
    readonly ahead: readonly (readonly Mark[])[];
}

export const begun = (now: readonly Mark[]): History => ({ past: [], now, ahead: [] });
export const done = (history: History, now: readonly Mark[]): History => ({ past: [...history.past, history.now], now, ahead: [] });
export const undone = (history: History): History => {
    const before = history.past.at(-1);
    return before === undefined ? history : { past: history.past.slice(0, -1), now: before, ahead: [history.now, ...history.ahead] };
};
export const redone = (history: History): History => {
    const [next, ...ahead] = history.ahead;
    return next === undefined ? history : { past: [...history.past, history.now], now: next, ahead };
};

/* DRAWN. */

type Pen = CanvasRenderingContext2D;

const through = (pen: Pen, points: readonly Point[]): void => {
    const [first, ...rest] = points;
    if (first === undefined) {
        return;
    }
    pen.beginPath();
    pen.moveTo(first.x, first.y);
    // Round the corners a hand's few points make: through the middle between two, bent by the one between.
    rest.forEach((point, nth) => {
        const next = rest[nth + 1];
        if (next === undefined) {
            pen.lineTo(point.x, point.y);
        } else {
            pen.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
        }
    });
    pen.stroke();
};

const arrow = (pen: Pen, from: Point, to: Point, dense: number): void => {
    const length = between(from, to);
    if (length < 1) {
        return;
    }
    const [x, y] = [(to.x - from.x) / length, (to.y - from.y) / length];
    const head = Math.min(length, 17 * dense);
    const at = (along: number, aside: number): [number, number] => [from.x + x * along - y * aside, from.y + y * along + x * aside];
    const [thin, thick, wide] = [0.8 * dense, 2.6 * dense, 8.5 * dense];
    // One shape from a fine tail to its head.
    pen.beginPath();
    pen.moveTo(...at(0, thin));
    pen.lineTo(...at(length - head * 0.86, thick));
    pen.lineTo(...at(length - head, wide));
    pen.lineTo(...at(length, 0));
    pen.lineTo(...at(length - head, -wide));
    pen.lineTo(...at(length - head * 0.86, -thick));
    pen.lineTo(...at(0, -thin));
    pen.closePath();
    pen.lineWidth = 1.6 * dense;
    pen.stroke();
    pen.fill();
};

/** Words of the colour's own on it. */
const inkOn = (colour: Colour): string => (colour === `#ffffff` || colour === `#f5b83d` ? `#14161c` : `#ffffff`);

/**
 * What is there, as a few big squares: each is one colour, the middle of many pixels shifted a little by chance, so that
 * what was written cannot be worked out from them.
 */
const hide = (pen: Pen, picture: CanvasImageSource, area: Area, dense: number): void => {
    const [x, y] = [Math.round(area.x), Math.round(area.y)];
    const [width, height] = [Math.round(area.width), Math.round(area.height)];
    if (width < 1 || height < 1) {
        return;
    }
    const side = Math.max(14 * dense, Math.min(width, height) / 5);
    const [across, down] = [Math.max(1, Math.ceil(width / side)), Math.max(1, Math.ceil(height / side))];
    const small = document.createElement(`canvas`);
    [small.width, small.height] = [across, down];
    const own = small.getContext(`2d`)!;
    // In halves: at once, only the few pixels nearest to each square's middle would be read.
    let [from, wide, high]: [CanvasImageSource, number, number] = [picture, width, height];
    let [left, top] = [x, y];
    while (wide > across * 2 && high > down * 2) {
        const half = document.createElement(`canvas`);
        [half.width, half.height] = [Math.ceil(wide / 2), Math.ceil(high / 2)];
        half.getContext(`2d`)!.drawImage(from, left, top, wide, high, 0, 0, half.width, half.height);
        [from, wide, high, left, top] = [half, half.width, half.height, 0, 0];
    }
    own.drawImage(from, left, top, wide, high, 0, 0, across, down);
    const squares = own.getImageData(0, 0, across, down);
    // The same chance each time it is drawn, so the squares stand still while something else moves.
    let seed = (x * 73_856_093) ^ (y * 19_349_663) ^ (width * 83_492_791);
    for (let at = 0; at < squares.data.length; at += 4) {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
        const off = ((seed >> 16) % 29) - 14;
        for (let part = at; part < at + 3; part++) {
            squares.data[part]! += off;
        }
        squares.data[at + 3] = 255;
    }
    own.putImageData(squares, 0, 0);
    pen.imageSmoothingEnabled = false;
    pen.drawImage(small, 0, 0, across, down, x, y, width, height);
    pen.imageSmoothingEnabled = true;
};

/** Draws `mark` in the picture's pixels, `dense` of them to one of the screen's; `picture` is what a hidden part hides. */
export const draw = (pen: Pen, mark: Mark, picture: CanvasImageSource, dense: number): void => {
    pen.save();
    pen.lineCap = `round`;
    pen.lineJoin = `round`;
    pen.strokeStyle = mark.colour;
    pen.fillStyle = mark.colour;
    pen.lineWidth = LINE * dense;
    switch (mark.kind) {
        case `arrow`:
            arrow(pen, mark.from, mark.to, dense);
            break;
        case `box`: {
            const { x, y, width, height } = mark.area;
            pen.beginPath();
            pen.roundRect(x, y, width, height, Math.min(6 * dense, width / 2, height / 2));
            pen.stroke();
            break;
        }
        case `pen`:
            through(pen, mark.points);
            break;
        case `highlight`:
            // Read through, on a light page and a dark one.
            pen.globalAlpha = 0.38;
            pen.lineWidth = 20 * dense;
            pen.lineCap = `butt`;
            through(pen, mark.points);
            break;
        case `text`: {
            pen.font = fontOf(600, FONT * dense);
            pen.textBaseline = `top`;
            // Read on any ground: a fine edge of the other shade.
            pen.lineWidth = 4 * dense;
            pen.strokeStyle = inkOn(mark.colour) === `#ffffff` ? `rgba(255,255,255,.92)` : `rgba(12,14,20,.75)`;
            mark.words.split(`\n`).forEach((line, nth) => {
                const y = mark.at.y + (nth * LEADING + 0.14) * FONT * dense;
                pen.strokeText(line, mark.at.x, y);
                pen.fillText(line, mark.at.x, y);
            });
            break;
        }
        case `step`:
            pen.beginPath();
            pen.arc(mark.at.x, mark.at.y, STEP * dense, 0, Math.PI * 2);
            pen.fill();
            pen.fillStyle = inkOn(mark.colour);
            pen.font = fontOf(700, 14 * dense);
            pen.textAlign = `center`;
            pen.textBaseline = `middle`;
            pen.fillText(String(mark.nth), mark.at.x, mark.at.y + 0.6 * dense);
            break;
        case `hide`:
            hide(pen, picture, mark.area, dense);
            break;
        default:
    }
    pen.restore();
};

/** What is hidden is hidden from under everything else drawn. Pure. */
export const inOrder = (marks: readonly Mark[]): Mark[] => [
    ...marks.filter((mark) => mark.kind === `hide`),
    ...marks.filter((mark) => mark.kind !== `hide`),
];

/** `area` of the picture with all that was drawn on it, as a PNG. */
export const packed = async (picture: HTMLCanvasElement, area: Area, marks: readonly Mark[], dense: number): Promise<Uint8Array> => {
    const sheet = document.createElement(`canvas`);
    [sheet.width, sheet.height] = [area.width, area.height];
    const pen = sheet.getContext(`2d`)!;
    pen.drawImage(picture, -area.x, -area.y);
    pen.translate(-area.x, -area.y);
    for (const mark of inOrder(marks)) {
        draw(pen, mark, picture, dense);
    }
    const blob = await new Promise<Blob | null>((resolve) => {
        sheet.toBlob(resolve, `image/png`);
    });
    if (blob === null) {
        throw new Error(`The picture could not be packed.`);
    }
    return new Uint8Array(await blob.arrayBuffer());
};
