import { type Any, apply, kindOf, native, type Patches } from "./patches.js";
import { dice } from "./seed.js";

// A CANVAS READ BACK. Two computers draw the same words a little differently, by their fonts, their graphics card and its
// driver, which tells them apart. So some of the pixels a page reads are off by one part in 256, by what is drawn and by the
// site. Nobody sees it, and the same drawing reads the same each time, or a page could take the middle of many.
//
// Only where one pixel differs from the next: that is where computers differ too, and a page that reads one colour, or
// looks whether anything is drawn, gets what is there.

/** How many places are tried, and how far from each the next edge is looked for. */
const TRIES = 256;
const REACH = 32;
/** So many pixels say what is drawn, and so many are read of a large canvas to be saved. */
const SAMPLES = 65_536;
const MOST = 4_000_000;
/** Less than half there, a pixel is kept too coarsely for its last bit to be. */
const SOLID = 128;

/** Changes some of `bytes`, four to a pixel, and says whether any was there to be changed. */
export const touch = (bytes: Uint8ClampedArray, seed: Uint32Array): boolean => {
    const pixels = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
    const { length } = pixels;
    // Odd, so it does not go down one column of the picture.
    const step = Math.floor(length / SAMPLES) | 1;
    let drawn = length;
    for (let at = 0; at < length; at += step) {
        drawn = Math.imul(drawn ^ (pixels[at] ?? 0), 0x9e3779b1);
        drawn ^= drawn >>> 15;
    }
    const next = dice((seed[0] ?? 0) ^ drawn, seed[1] ?? 0, seed[2] ?? 0, seed[3] ?? 0);
    let touched = false;
    for (let tried = 0; tried < TRIES; tried += 1) {
        const from = next() % length;
        const colour = next() % 3;
        for (let at = from; at < from + REACH && at + 1 < length; at += 1) {
            if (pixels[at] !== pixels[at + 1] && (bytes[at * 4 + 3] ?? 0) >= SOLID) {
                const place = at * 4 + colour;
                bytes[place] = (bytes[place] ?? 0) ^ 1;
                touched = true;
                break;
            }
        }
    }
    return touched;
};

const COLOURS = [`colorSpace`, `colorType`, `pixelFormat`];

export const disguisePictures = (patches: Patches, seed: () => Uint32Array): void => {
    const page = globalThis as Any;
    const create = native(kindOf(`Document`), `createElement`);
    for (const [canvas, pen, saves] of [
        [`HTMLCanvasElement`, `CanvasRenderingContext2D`, [`toDataURL`, `toBlob`]],
        [`OffscreenCanvas`, `OffscreenCanvasRenderingContext2D`, [`convertToBlob`]],
    ] as const) {
        const [kind, tool, Made] = [kindOf(canvas), kindOf(pen), page[canvas]];
        const [open, draw, get, put] = [
            native(kind, `getContext`),
            native(tool, `drawImage`),
            native(tool, `getImageData`),
            native(tool, `putImageData`),
        ];
        if (open === undefined || draw === undefined || get === undefined || put === undefined) {
            continue;
        }
        /** The colours a canvas was opened in, which its copy must be to lose none. */
        const colours = new WeakMap<object, object>();
        patches.call(kind, `getContext`, (real, self, args) => {
            const made: unknown = apply(real, self, args);
            const asked = args[1];
            if (made !== null && typeof asked === `object` && asked !== null && COLOURS.some((name) => name in asked)) {
                colours.set(self, Object.fromEntries(COLOURS.filter((name) => name in asked).map((name) => [name, asked[name]])));
            }
            return made;
        });
        const copied = (from: Any): unknown => {
            const [width, height]: [number, number] = [from.width, from.height];
            if (!(width * height > 1)) {
                return undefined;
            }
            const copy = canvas === `OffscreenCanvas` ? new Made(width, height) : create?.(page.document, `canvas`);
            copy.width = width;
            copy.height = height;
            const over = open(copy, `2d`, { ...colours.get(from), willReadFrequently: true });
            draw(over, from, 0, 0);
            const rows = Math.min(height, Math.max(1, Math.floor(MOST / width)));
            const top = (seed()[4] ?? 0) % (height - rows + 1);
            const part = get(over, 0, top, width, rows);
            if (!touch(part.data, seed())) {
                return undefined;
            }
            put(over, part, 0, top);
            return copy;
        };
        for (const save of saves) {
            patches.call(kind, save, (real, self, args) => {
                let copy: unknown;
                try {
                    copy = copied(self);
                } catch {
                    // allow(silent-catch): one that may not be read, by its site or at its size: the real one says so.
                }
                return apply(real, copy ?? self, args);
            });
        }
        patches.call(tool, `getImageData`, (real, self, args) => {
            const read = apply(real, self, args);
            if (read.data instanceof Uint8ClampedArray) {
                touch(read.data, seed());
            }
            return read;
        });
    }
};
