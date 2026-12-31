import { crc32, deflateSync, inflateSync } from "node:zlib";
import { DesktopError, type Pixels, type Rect } from "./types.js";

/* PNG in and out with nothing but node:zlib, because this package ships inside a single-file binary that no
   native image library loads into. Enough of the format for what screenshot tools write: every colour type, bit
   depths 1–16, no interlacing. Pixels are held as 8-bit RGB: a screen has no transparency worth keeping. */

export type { Pixels } from "./types.js";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Samples per pixel for each colour type: grey, RGB, palette index, grey+alpha, RGBA.
const CHANNELS = new Map([
    [0, 1],
    [2, 3],
    [3, 1],
    [4, 2],
    [6, 4],
]);

interface Header {
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly colour: number;
}

// The chunks that carry pixels, gathered in one pass; the rest (text, gamma, timestamps) are skipped.
const readChunks = (png: Buffer) => {
    if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) {
        throw new DesktopError("That is not a PNG.");
    }
    let header: Header | undefined;
    let palette: Buffer | undefined;
    const parts: Buffer[] = [];
    for (let at = 8; at + 8 <= png.length; ) {
        const length = png.readUInt32BE(at);
        const type = png.toString("latin1", at + 4, at + 8);
        const body = png.subarray(at + 8, at + 8 + length);
        if (type === "IHDR") {
            if (body[12] !== 0) {
                throw new DesktopError("This PNG is interlaced, which the screen reader here does not decode.");
            }
            header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8] ?? 0, colour: body[9] ?? 0 };
        } else if (type === "PLTE") {
            palette = body;
        } else if (type === "IDAT") {
            parts.push(body);
        } else if (type === "IEND") {
            break;
        }
        at += 12 + length;
    }
    if (header === undefined || !CHANNELS.has(header.colour) || ![1, 2, 4, 8, 16].includes(header.depth)) {
        throw new DesktopError("This PNG has a layout the screen reader here does not decode.");
    }
    return { header, palette, data: Buffer.concat(parts) };
};

const paeth = (left: number, up: number, upLeft: number): number => {
    const estimate = left + up - upLeft;
    const toLeft = estimate >= left ? estimate - left : left - estimate;
    const toUp = estimate >= up ? estimate - up : up - estimate;
    const toUpLeft = estimate >= upLeft ? estimate - upLeft : upLeft - estimate;
    if (toLeft <= toUp && toLeft <= toUpLeft) {
        return left;
    }
    return toUp <= toUpLeft ? up : upLeft;
};

// One row's filter undone in place: `data` holds every row, each after its filter byte, and the row above (at
// `previous`, or -1 for none) has already been undone. One function per filter, each a single loop, since these run
// once per byte of a 4K screen.
interface Row {
    readonly data: Uint8Array;
    readonly start: number;
    readonly previous: number;
    readonly stride: number;
    readonly bpp: number;
}

const unSub = ({ data, start, stride, bpp }: Row): void => {
    const end = start + stride;
    for (let index = start + bpp; index < end; index += 1) {
        data[index] = ((data[index] ?? 0) + (data[index - bpp] ?? 0)) & 0xff;
    }
};

const unUp = ({ data, start, previous, stride }: Row): void => {
    if (previous < 0) {
        return;
    }
    for (let index = 0; index < stride; index += 1) {
        data[start + index] = ((data[start + index] ?? 0) + (data[previous + index] ?? 0)) & 0xff;
    }
};

const unAverage = ({ data, start, previous, stride, bpp }: Row): void => {
    const first = Math.min(bpp, stride);
    if (previous < 0) {
        for (let index = first; index < stride; index += 1) {
            data[start + index] = ((data[start + index] ?? 0) + ((data[start + index - bpp] ?? 0) >> 1)) & 0xff;
        }
        return;
    }
    for (let index = 0; index < first; index += 1) {
        data[start + index] = ((data[start + index] ?? 0) + ((data[previous + index] ?? 0) >> 1)) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        const left = data[start + index - bpp] ?? 0;
        const up = data[previous + index] ?? 0;
        data[start + index] = ((data[start + index] ?? 0) + ((left + up) >> 1)) & 0xff;
    }
};

const unPaeth = ({ data, start, previous, stride, bpp }: Row): void => {
    const first = Math.min(bpp, stride);
    if (previous < 0) {
        for (let index = first; index < stride; index += 1) {
            data[start + index] = ((data[start + index] ?? 0) + (data[start + index - bpp] ?? 0)) & 0xff;
        }
        return;
    }
    for (let index = 0; index < first; index += 1) {
        data[start + index] = ((data[start + index] ?? 0) + (data[previous + index] ?? 0)) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        const left = data[start + index - bpp] ?? 0;
        const up = data[previous + index] ?? 0;
        const upLeft = data[previous + index - bpp] ?? 0;
        data[start + index] = ((data[start + index] ?? 0) + paeth(left, up, upLeft)) & 0xff;
    }
};

const UNFILTER = [() => undefined, unSub, unUp, unAverage, unPaeth];

const unfilter = (row: Row): void => {
    const filter = row.data[row.start - 1] ?? 0;
    const undo = UNFILTER[filter];
    if (undo === undefined) {
        throw new DesktopError(`This PNG uses row filter ${filter}, which the format does not define.`);
    }
    undo(row);
};

// The sample at `index` of an unfiltered row starting at `start`, scaled to 8 bits. Sub-byte depths pack from the
// high bit down.
const sample = (data: Uint8Array, start: number, index: number, depth: number): number => {
    if (depth === 8) {
        return data[start + index] ?? 0;
    }
    if (depth === 16) {
        return data[start + index * 2] ?? 0;
    }
    const perByte = 8 / depth;
    const byte = data[start + Math.floor(index / perByte)] ?? 0;
    const value = (byte >> (8 - depth * ((index % perByte) + 1))) & ((1 << depth) - 1);
    return Math.round((value * 255) / ((1 << depth) - 1));
};

// A palette index is not scaled: it names an entry.
const paletteIndex = (data: Uint8Array, start: number, index: number, depth: number): number => {
    if (depth === 8) {
        return data[start + index] ?? 0;
    }
    const perByte = 8 / depth;
    const byte = data[start + Math.floor(index / perByte)] ?? 0;
    return (byte >> (8 - depth * ((index % perByte) + 1))) & ((1 << depth) - 1);
};

// One unfiltered row into RGB. The two layouts screenshot tools write (8-bit RGB, 8-bit RGBA) are copied straight;
// the rest go sample by sample.
const toRgb = (data: Uint8Array, start: number, out: Uint8Array, at: number, width: number, header: Header, palette: Buffer | undefined): void => {
    const { depth, colour } = header;
    if (depth === 8 && colour === 2) {
        out.set(data.subarray(start, start + width * 3), at);
        return;
    }
    if (depth === 8 && colour === 6) {
        for (let x = 0, from = start, to = at; x < width; x++, from += 4, to += 3) {
            out[to] = data[from] ?? 0;
            out[to + 1] = data[from + 1] ?? 0;
            out[to + 2] = data[from + 2] ?? 0;
        }
        return;
    }
    const channels = CHANNELS.get(colour) ?? 1;
    for (let x = 0, to = at; x < width; x++, to += 3) {
        if (colour === 3) {
            const entry = paletteIndex(data, start, x, depth) * 3;
            out[to] = palette?.[entry] ?? 0;
            out[to + 1] = palette?.[entry + 1] ?? 0;
            out[to + 2] = palette?.[entry + 2] ?? 0;
        } else if (colour === 0 || colour === 4) {
            const grey = sample(data, start, x * channels, depth);
            out[to] = grey;
            out[to + 1] = grey;
            out[to + 2] = grey;
        } else {
            out[to] = sample(data, start, x * channels, depth);
            out[to + 1] = sample(data, start, x * channels + 1, depth);
            out[to + 2] = sample(data, start, x * channels + 2, depth);
        }
    }
};

export const decodePng = (png: Buffer): Pixels => {
    const { header, palette, data } = readChunks(png);
    const { width, height, depth, colour } = header;
    const channels = CHANNELS.get(colour) ?? 1;
    const stride = Math.ceil((width * channels * depth) / 8);
    const bpp = Math.max(1, Math.ceil((channels * depth) / 8));
    const raw = new Uint8Array(inflateSync(data));
    if (raw.length < (stride + 1) * height) {
        throw new DesktopError("This PNG ends before its last row.");
    }
    const out = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) {
        const start = y * (stride + 1) + 1;
        unfilter({ data: raw, start, previous: y === 0 ? -1 : start - stride - 1, stride, bpp });
        toRgb(raw, start, out, y * width * 3, width, header, palette);
    }
    return { width, height, data: out };
};

const chunk = (type: string, body: Uint8Array): Buffer => {
    const out = Buffer.allocUnsafe(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    out.set(body, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
};

const signedAbs = (byte: number): number => (byte < 128 ? byte : 256 - byte);

const rowsEqual = (data: Uint8Array, row: number, previous: number, stride: number): boolean => {
    for (let index = 0; index < stride; index += 1) {
        if (data[row + index] !== data[previous + index]) {
            return false;
        }
    }
    return true;
};

// Samples across a row (no allocations) to pick the filter leaving the smallest sum of signed bytes: what makes flat
// UI screenshots compress to a fraction of their raw size without scanning every byte four times.
const pickRowFilter = (data: Uint8Array, row: number, previous: number, stride: number, y: number): number => {
    const step = stride > 384 ? 12 : 3;
    if (y === 0) {
        let scoreNone = 0;
        let scoreSub = 0;
        for (let index = 3; index < stride; index += step) {
            const value = data[row + index] ?? 0;
            scoreNone += signedAbs(value);
            scoreSub += signedAbs((value - (data[row + index - 3] ?? 0)) & 0xff);
        }
        return scoreSub < scoreNone ? 1 : 0;
    }
    let scoreNone = 0;
    let scoreSub = 0;
    let scoreUp = 0;
    let scorePaeth = 0;
    for (let index = 3; index < stride; index += step) {
        const value = data[row + index] ?? 0;
        const left = data[row + index - 3] ?? 0;
        const up = data[previous + index] ?? 0;
        const upLeft = data[previous + index - 3] ?? 0;
        scoreNone += signedAbs(value);
        scoreSub += signedAbs((value - left) & 0xff);
        scoreUp += signedAbs((value - up) & 0xff);
        scorePaeth += signedAbs((value - paeth(left, up, upLeft)) & 0xff);
    }
    let best = 2;
    let least = scoreUp;
    if (scoreSub < least) {
        best = 1;
        least = scoreSub;
    }
    if (scorePaeth < least) {
        best = 4;
        least = scorePaeth;
    }
    return scoreNone < least ? 0 : best;
};

const writeFilteredRow = (data: Uint8Array, row: number, previous: number, stride: number, filter: number, out: Uint8Array, dst: number): void => {
    out[dst] = filter;
    const target = dst + 1;
    if (filter === 0) {
        out.set(data.subarray(row, row + stride), target);
        return;
    }
    if (filter === 1) {
        const first = Math.min(3, stride);
        for (let index = 0; index < first; index += 1) {
            out[target + index] = data[row + index] ?? 0;
        }
        for (let index = first; index < stride; index += 1) {
            out[target + index] = ((data[row + index] ?? 0) - (data[row + index - 3] ?? 0)) & 0xff;
        }
        return;
    }
    if (filter === 2) {
        for (let index = 0; index < stride; index += 1) {
            out[target + index] = ((data[row + index] ?? 0) - (data[previous + index] ?? 0)) & 0xff;
        }
        return;
    }
    const first = Math.min(3, stride);
    for (let index = 0; index < first; index += 1) {
        out[target + index] = ((data[row + index] ?? 0) - (data[previous + index] ?? 0)) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        const left = data[row + index - 3] ?? 0;
        const up = data[previous + index] ?? 0;
        const upLeft = data[previous + index - 3] ?? 0;
        out[target + index] = ((data[row + index] ?? 0) - paeth(left, up, upLeft)) & 0xff;
    }
};

// Every row, its filter byte first, filtered the way pickRowFilter chose. Rows identical to the one above short-circuit
// straight to Up (all zeros, already zeroed in `out`).
const filterRows = (pixels: Pixels): Uint8Array => {
    const stride = pixels.width * 3;
    const out = new Uint8Array((stride + 1) * pixels.height);
    for (let y = 0; y < pixels.height; y += 1) {
        const row = y * stride;
        const previous = row - stride;
        const dst = y * (stride + 1);
        if (y > 0 && rowsEqual(pixels.data, row, previous, stride)) {
            out[dst] = 2;
            continue;
        }
        const filter = pickRowFilter(pixels.data, row, previous, stride, y);
        writeFilteredRow(pixels.data, row, previous, stride, filter, out, dst);
    }
    return out;
};

export const encodePng = (pixels: Pixels): Buffer => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(pixels.width, 0);
    header.writeUInt32BE(pixels.height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
        SIGNATURE,
        chunk("IHDR", header),
        // Level 4 keeps lazy matching (nearly level 6's size on flat UI) at ~2x deflate speed.
        chunk("IDAT", deflateSync(filterRows(pixels), { level: 4 })),
        chunk("IEND", new Uint8Array(0)),
    ]);
};

// The part of `pixels` inside `rect`, clipped to the image; a rect wholly outside it is refused.
export const crop = (pixels: Pixels, rect: Rect): Pixels => {
    const left = Math.max(0, Math.floor(rect.x));
    const top = Math.max(0, Math.floor(rect.y));
    const right = Math.min(pixels.width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(pixels.height, Math.ceil(rect.y + rect.height));
    if (right <= left || bottom <= top) {
        throw new DesktopError(`That region (${rect.x}, ${rect.y}, ${rect.width}×${rect.height}) is outside the screen.`);
    }
    if (left === 0 && top === 0 && right === pixels.width && bottom === pixels.height) {
        return pixels;
    }
    const width = right - left;
    const out = new Uint8Array(width * (bottom - top) * 3);
    for (let y = top; y < bottom; y++) {
        out.set(pixels.data.subarray((y * pixels.width + left) * 3, (y * pixels.width + right) * 3), (y - top) * width * 3);
    }
    return { width, height: bottom - top, data: out };
};

// For each destination index along one axis, the source pixels it covers and how much of each: an area average,
// which keeps thin text and one-pixel borders visible where nearest-neighbour or bilinear would drop them. Flat
// arrays rather than objects, since the passes below read them for every pixel.
interface Contributions {
    // Destination index i covers source pixels first[i] .. first[i] + count[i] - 1, weighted weights[offset[i] + k].
    readonly first: Int32Array;
    readonly count: Int32Array;
    readonly offset: Int32Array;
    readonly weights: Float32Array;
}

const contributions = (from: number, to: number): Contributions => {
    const ratio = from / to;
    const first = new Int32Array(to);
    const count = new Int32Array(to);
    const offset = new Int32Array(to);
    const weights = new Float32Array(to * (Math.ceil(ratio) + 2));
    let used = 0;
    for (let index = 0; index < to; index++) {
        const begin = index * ratio;
        const end = Math.min(from, begin + ratio);
        const start = Math.floor(begin);
        const stop = Math.ceil(end);
        first[index] = start;
        count[index] = stop - start;
        offset[index] = used;
        for (let source = start; source < stop; source++) {
            weights[used++] = (Math.min(end, source + 1) - Math.max(begin, source)) / ratio;
        }
    }
    return { first, count, offset, weights };
};

// One vertically-shrunk row into a reusable scratch buffer, keeping working memory at one row (~45 KB for 4K)
// instead of a full intermediate float image (~37 MB).
const shrinkRow = (src: Uint8Array, rowWidth: number, down: Contributions, y: number, scratch: Float32Array): void => {
    const from = down.first[y] ?? 0;
    const count = down.count[y] ?? 0;
    const offset = down.offset[y] ?? 0;
    const firstWeight = down.weights[offset] ?? 0;
    const firstSource = from * rowWidth;
    for (let x = 0; x < rowWidth; x += 1) {
        scratch[x] = (src[firstSource + x] ?? 0) * firstWeight;
    }
    for (let k = 1; k < count; k += 1) {
        const weight = down.weights[offset + k] ?? 0;
        const source = (from + k) * rowWidth;
        for (let x = 0; x < rowWidth; x += 1) {
            scratch[x] = (scratch[x] ?? 0) + (src[source + x] ?? 0) * weight;
        }
    }
};

// Horizontally shrinks the scratch row into `out` starting at `dstRow`.
const shrinkRowAcross = (scratch: Float32Array, across: Contributions, targetWidth: number, out: Uint8Array, dstRow: number): void => {
    for (let x = 0; x < targetWidth; x += 1) {
        const from = across.first[x] ?? 0;
        const count = across.count[x] ?? 0;
        const offset = across.offset[x] ?? 0;
        let red = 0;
        let green = 0;
        let blue = 0;
        for (let k = 0; k < count; k += 1) {
            const weight = across.weights[offset + k] ?? 0;
            const at = (from + k) * 3;
            red += (scratch[at] ?? 0) * weight;
            green += (scratch[at + 1] ?? 0) * weight;
            blue += (scratch[at + 2] ?? 0) * weight;
        }
        const to = dstRow + x * 3;
        out[to] = red >= 254.5 ? 255 : (red + 0.5) | 0;
        out[to + 1] = green >= 254.5 ? 255 : (green + 0.5) | 0;
        out[to + 2] = blue >= 254.5 ? 255 : (blue + 0.5) | 0;
    }
};

// Down to `width`×`height`, never up: a request at or above the source size answers the source.
export const downscale = (pixels: Pixels, width: number, height: number): Pixels => {
    if (width >= pixels.width && height >= pixels.height) {
        return pixels;
    }
    const targetWidth = Math.max(1, Math.min(width, pixels.width));
    const targetHeight = Math.max(1, Math.min(height, pixels.height));
    const down = contributions(pixels.height, targetHeight);
    const across = contributions(pixels.width, targetWidth);
    const rowWidth = pixels.width * 3;
    const scratch = new Float32Array(rowWidth);
    const out = new Uint8Array(targetWidth * targetHeight * 3);
    for (let y = 0; y < targetHeight; y += 1) {
        shrinkRow(pixels.data, rowWidth, down, y, scratch);
        shrinkRowAcross(scratch, across, targetWidth, out, y * targetWidth * 3);
    }
    return { width: targetWidth, height: targetHeight, data: out };
};
