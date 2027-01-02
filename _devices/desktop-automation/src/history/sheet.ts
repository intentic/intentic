import { drawMarks } from "../draw.js";
import { downscale, type Pixels } from "../png.js";
import type { Rect } from "../types.js";
import type { KeptScreen, Moment, Past } from "./kept.js";

/* SEVERAL MOMENTS IN ONE PICTURE, each what changed then with some of what was around it, numbered. Twelve whole screens
   would cost twelve pictures, and what somebody means is found in one look at this. */

const ACROSS = 4;
const GAP = 8;
const CELL = { width: 358, height: 224 } as const;
// The least of the screen that is shown of a moment, in its pixels: two cells' worth, in which text can still be made out.
const LEAST = { width: CELL.width * 1.6, height: CELL.height * 1.6 } as const;

// The part with what is around it, as wide to its height as a cell, on the screen.
export const framed = ([x, y, width, height]: Moment["part"], screen: { readonly width: number; readonly height: number }): Rect => {
    const ratio = CELL.width / CELL.height;
    const tall = Math.max(height * 1.15, (width * 1.15) / ratio, LEAST.height);
    const size = { width: Math.min(screen.width, Math.round(tall * ratio)), height: Math.min(screen.height, Math.round(tall)) };
    const along = (from: number, length: number, take: number, most: number): number => Math.round(Math.min(Math.max(0, from + length / 2 - take / 2), most - take));
    return { x: along(x, width, size.width, screen.width), y: along(y, height, size.height, screen.height), ...size };
};

const put = (sheet: Pixels, cell: Pixels, left: number, top: number): void => {
    for (let y = 0; y < cell.height; y++) {
        sheet.data.set(cell.data.subarray(y * cell.width * 3, (y + 1) * cell.width * 3), ((top + y) * sheet.width + left) * 3);
    }
};

/** The sheet of these moments; undefined where there is none to show. */
export const sheetOf = async (kept: KeptScreen, { screens }: Past, moments: readonly Moment[]): Promise<Pixels | undefined> => {
    if (moments.length === 0) {
        return undefined;
    }
    const across = Math.min(ACROSS, moments.length);
    const down = Math.ceil(moments.length / across);
    const [width, height] = [across * (CELL.width + GAP) - GAP, down * (CELL.height + GAP) - GAP];
    const sheet: Pixels = { width, height, data: new Uint8Array(width * height * 3).fill(128) };
    for (const [index, moment] of moments.entries()) {
        const screen = screens[moment.screen];
        // gone in the meantime: its place stays empty
        const region = screen === undefined ? undefined : framed(moment.part, screen);
        const picture = region === undefined ? undefined : await kept.picture(moment.number, region).catch(() => undefined);
        if (region === undefined || picture === undefined) {
            continue;
        }
        const scale = Math.min(1, CELL.width / picture.width, CELL.height / picture.height);
        const cell = downscale(picture, Math.floor(picture.width * scale), Math.floor(picture.height * scale));
        const [x, y, wide, high] = moment.part;
        const box = { x: Math.round((x - region.x) * scale), y: Math.round((y - region.y) * scale), width: Math.round(wide * scale), height: Math.round(high * scale) };
        put(sheet, drawMarks(cell, [{ label: String(moment.number), box }]), (index % across) * (CELL.width + GAP), Math.floor(index / across) * (CELL.height + GAP));
    }
    return sheet;
};
