import { crc32, deflateSync, inflateSync } from "node:zlib";
import { DesktopError, type Pixels, type Rect } from "./types.js";

/* PNG in and out with nothing but node:zlib, because this package ships inside a single-file binary that no
   native image library loads into. Enough of the format for what screenshot tools write: every colour type, bit
   depths 1–16, no interlacing. Pixels are held as 8-bit RGB: a screen has no transparency worth keeping. */

export type { Pixels } from "./types.js";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Precomputed IEND chunk (length 0, "IEND", CRC 0xae426082).
const IEND_CHUNK = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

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
        const t0 = png[at + 4]!;
        const t1 = png[at + 5]!;
        const t2 = png[at + 6]!;
        const t3 = png[at + 7]!;
        if (t0 === 0x49 && t1 === 0x48 && t2 === 0x44 && t3 === 0x52) {
            const body = png.subarray(at + 8, at + 8 + length);
            if (body[12] !== 0) {
                throw new DesktopError("This PNG is interlaced, which the screen reader here does not decode.");
            }
            header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8] ?? 0, colour: body[9] ?? 0 };
        } else if (t0 === 0x50 && t1 === 0x4c && t2 === 0x54 && t3 === 0x45) {
            palette = png.subarray(at + 8, at + 8 + length);
        } else if (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) {
            parts.push(png.subarray(at + 8, at + 8 + length));
        } else if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) {
            break;
        }
        at += 12 + length;
    }
    if (header === undefined || !CHANNELS.has(header.colour) || ![1, 2, 4, 8, 16].includes(header.depth)) {
        throw new DesktopError("This PNG has a layout the screen reader here does not decode.");
    }
    const data = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
    return { header, palette, data };
};

// One row's filter undone in place: `data` holds every row, each after its filter byte, and the row above (at
// `previous`, or -1 for none) has already been undone. `decodePng` verifies `data.length >= (stride + 1) * height`
// up front so indexed reads inside these hot loops stay in bounds without per-byte nullish checks.
const unSub = (data: Uint8Array, start: number, stride: number, bpp: number): void => {
    const end = start + stride;
    for (let index = start + bpp; index < end; index += 1) {
        data[index] = (data[index]! + data[index - bpp]!) & 0xff;
    }
};

const unUp = (data: Uint8Array, start: number, previous: number, stride: number): void => {
    if (previous < 0) {
        return;
    }
    for (let index = 0; index < stride; index += 1) {
        data[start + index] = (data[start + index]! + data[previous + index]!) & 0xff;
    }
};

const unAverage = (data: Uint8Array, start: number, previous: number, stride: number, bpp: number): void => {
    const first = bpp < stride ? bpp : stride;
    if (previous < 0) {
        for (let index = first; index < stride; index += 1) {
            data[start + index] = (data[start + index]! + (data[start + index - bpp]! >> 1)) & 0xff;
        }
        return;
    }
    for (let index = 0; index < first; index += 1) {
        data[start + index] = (data[start + index]! + (data[previous + index]! >> 1)) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        data[start + index] = (data[start + index]! + ((data[start + index - bpp]! + data[previous + index]!) >> 1)) & 0xff;
    }
};

const unPaeth = (data: Uint8Array, start: number, previous: number, stride: number, bpp: number): void => {
    const first = bpp < stride ? bpp : stride;
    if (previous < 0) {
        for (let index = first; index < stride; index += 1) {
            data[start + index] = (data[start + index]! + data[start + index - bpp]!) & 0xff;
        }
        return;
    }
    for (let index = 0; index < first; index += 1) {
        data[start + index] = (data[start + index]! + data[previous + index]!) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        const left = data[start + index - bpp]!;
        const up = data[previous + index]!;
        const upLeft = data[previous + index - bpp]!;
        const estimate = left + up - upLeft;
        const toLeft = estimate >= left ? estimate - left : left - estimate;
        const toUp = estimate >= up ? estimate - up : up - estimate;
        const toUpLeft = estimate >= upLeft ? estimate - upLeft : upLeft - estimate;
        const predicted = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
        data[start + index] = (data[start + index]! + predicted) & 0xff;
    }
};

const unfilter = (data: Uint8Array, start: number, previous: number, stride: number, bpp: number): void => {
    const filter = data[start - 1]!;
    if (filter === 0) {
        return;
    }
    if (filter === 1) {
        unSub(data, start, stride, bpp);
    } else if (filter === 2) {
        unUp(data, start, previous, stride);
    } else if (filter === 3) {
        unAverage(data, start, previous, stride, bpp);
    } else if (filter === 4) {
        unPaeth(data, start, previous, stride, bpp);
    } else {
        throw new DesktopError(`This PNG uses row filter ${filter}, which the format does not define.`);
    }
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
        let from = start;
        let to = at;
        const end = start + width * 4;
        const limit = end - 16;
        for (; from <= limit; from += 16, to += 12) {
            out[to] = data[from]!;
            out[to + 1] = data[from + 1]!;
            out[to + 2] = data[from + 2]!;
            out[to + 3] = data[from + 4]!;
            out[to + 4] = data[from + 5]!;
            out[to + 5] = data[from + 6]!;
            out[to + 6] = data[from + 8]!;
            out[to + 7] = data[from + 9]!;
            out[to + 8] = data[from + 10]!;
            out[to + 9] = data[from + 12]!;
            out[to + 10] = data[from + 13]!;
            out[to + 11] = data[from + 14]!;
        }
        for (; from < end; from += 4, to += 3) {
            out[to] = data[from]!;
            out[to + 1] = data[from + 1]!;
            out[to + 2] = data[from + 2]!;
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
    // inflateSync returns a fresh Buffer (a Uint8Array subclass), safe to unfilter in place without a 25–33 MiB copy.
    const raw = inflateSync(data);
    if (raw.length < (stride + 1) * height) {
        throw new DesktopError("This PNG ends before its last row.");
    }
    const out = new Uint8Array(width * height * 3);
    const rowStep = stride + 1;
    const outRowStep = width * 3;
    for (let y = 0; y < height; y++) {
        const start = y * rowStep + 1;
        unfilter(raw, start, y === 0 ? -1 : start - rowStep, stride, bpp);
        toRgb(raw, start, out, y * outRowStep, width, header, palette);
    }
    return { width, height, data: out };
};

// Samples across a row (no allocations) to pick the filter leaving the smallest sum of signed bytes: what makes flat
// UI screenshots compress to a fraction of their raw size without scanning every byte four times.
const pickRowFilter = (data: Uint8Array, row: number, previous: number, stride: number, y: number): number => {
    const step = stride > 384 ? 12 : 3;
    if (y === 0) {
        let scoreNone = 0;
        let scoreSub = 0;
        for (let index = 3; index < stride; index += step) {
            const value = data[row + index]!;
            scoreNone += value < 128 ? value : 256 - value;
            const dSub = (value - data[row + index - 3]!) & 0xff;
            scoreSub += dSub < 128 ? dSub : 256 - dSub;
        }
        return scoreSub < scoreNone ? 1 : 0;
    }
    let scoreNone = 0;
    let scoreSub = 0;
    let scoreUp = 0;
    let scorePaeth = 0;
    for (let index = 3; index < stride; index += step) {
        const value = data[row + index]!;
        const left = data[row + index - 3]!;
        const up = data[previous + index]!;
        const upLeft = data[previous + index - 3]!;
        scoreNone += value < 128 ? value : 256 - value;
        const dSub = (value - left) & 0xff;
        scoreSub += dSub < 128 ? dSub : 256 - dSub;
        const dUp = (value - up) & 0xff;
        scoreUp += dUp < 128 ? dUp : 256 - dUp;
        const estimate = left + up - upLeft;
        const toLeft = estimate >= left ? estimate - left : left - estimate;
        const toUp = estimate >= up ? estimate - up : up - estimate;
        const toUpLeft = estimate >= upLeft ? estimate - upLeft : upLeft - estimate;
        const predicted = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
        const dPaeth = (value - predicted) & 0xff;
        scorePaeth += dPaeth < 128 ? dPaeth : 256 - dPaeth;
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
        const first = stride < 3 ? stride : 3;
        for (let index = 0; index < first; index += 1) {
            out[target + index] = data[row + index]!;
        }
        for (let index = first; index < stride; index += 1) {
            out[target + index] = (data[row + index]! - data[row + index - 3]!) & 0xff;
        }
        return;
    }
    if (filter === 2) {
        for (let index = 0; index < stride; index += 1) {
            out[target + index] = (data[row + index]! - data[previous + index]!) & 0xff;
        }
        return;
    }
    const first = stride < 3 ? stride : 3;
    for (let index = 0; index < first; index += 1) {
        out[target + index] = (data[row + index]! - data[previous + index]!) & 0xff;
    }
    for (let index = first; index < stride; index += 1) {
        const left = data[row + index - 3]!;
        const up = data[previous + index]!;
        const upLeft = data[previous + index - 3]!;
        const estimate = left + up - upLeft;
        const toLeft = estimate >= left ? estimate - left : left - estimate;
        const toUp = estimate >= up ? estimate - up : up - estimate;
        const toUpLeft = estimate >= upLeft ? estimate - upLeft : upLeft - estimate;
        const predicted = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
        out[target + index] = (data[row + index]! - predicted) & 0xff;
    }
};

// Every row, its filter byte first, filtered the way pickRowFilter chose. Rows identical to the one above short-circuit
// straight to Up (all zeros, already zeroed in `out`) via a 3-byte reject + SIMD Buffer.compare.
const filterRows = (pixels: Pixels): Uint8Array => {
    const stride = pixels.width * 3;
    const height = pixels.height;
    const data = pixels.data;
    const out = new Uint8Array((stride + 1) * height);
    const dataBuf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const mid = stride >> 1;
    const last = stride > 0 ? stride - 1 : 0;
    for (let y = 0; y < height; y += 1) {
        const row = y * stride;
        const previous = row - stride;
        const dst = y * (stride + 1);
        if (
            y > 0 &&
            stride > 0 &&
            data[row] === data[previous] &&
            data[row + mid] === data[previous + mid] &&
            data[row + last] === data[previous + last] &&
            dataBuf.compare(dataBuf, previous, previous + stride, row, row + stride) === 0
        ) {
            out[dst] = 2;
            continue;
        }
        const filter = pickRowFilter(data, row, previous, stride, y);
        writeFilteredRow(data, row, previous, stride, filter, out, dst);
    }
    return out;
};

export const encodePng = (pixels: Pixels): Buffer => {
    // Level 4 keeps lazy matching (nearly level 6's size on flat UI) at ~2x deflate speed.
    const compressed = deflateSync(filterRows(pixels), { level: 4 });
    // Single final allocation: 8 (sig) + 25 (IHDR) + 12 + compressed (IDAT) + 12 (IEND).
    const png = Buffer.allocUnsafe(57 + compressed.length);
    SIGNATURE.copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(pixels.width, 16);
    png.writeUInt32BE(pixels.height, 20);
    png[24] = 8;
    png[25] = 2;
    png[26] = 0;
    png[27] = 0;
    png[28] = 0;
    png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
    png.writeUInt32BE(compressed.length, 33);
    png.write("IDAT", 37, "latin1");
    compressed.copy(png, 41);
    png.writeUInt32BE(crc32(png.subarray(37, 41 + compressed.length)), 41 + compressed.length);
    IEND_CHUNK.copy(png, 45 + compressed.length);
    return png;
};

// Converts packed 32-bit little-endian BGRX (X11 ZPixmap, Windows IRAW) into 8-bit RGB, unrolled 4 pixels per step.
export const bgrxToRgb = (raw: Uint8Array, rawOffset: number, rowStride: number, width: number, height: number): Pixels => {
    const out = new Uint8Array(width * height * 3);
    if (rowStride === width * 4) {
        const end = rawOffset + width * height * 4;
        const limit = end - 16;
        let src = rawOffset;
        let dst = 0;
        for (; src <= limit; src += 16, dst += 12) {
            out[dst] = raw[src + 2]!;
            out[dst + 1] = raw[src + 1]!;
            out[dst + 2] = raw[src]!;
            out[dst + 3] = raw[src + 6]!;
            out[dst + 4] = raw[src + 5]!;
            out[dst + 5] = raw[src + 4]!;
            out[dst + 6] = raw[src + 10]!;
            out[dst + 7] = raw[src + 9]!;
            out[dst + 8] = raw[src + 8]!;
            out[dst + 9] = raw[src + 14]!;
            out[dst + 10] = raw[src + 13]!;
            out[dst + 11] = raw[src + 12]!;
        }
        for (; src < end; src += 4, dst += 3) {
            out[dst] = raw[src + 2]!;
            out[dst + 1] = raw[src + 1]!;
            out[dst + 2] = raw[src]!;
        }
        return { width, height, data: out };
    }
    for (let y = 0; y < height; y += 1) {
        let src = rawOffset + y * rowStride;
        const rowEnd = src + width * 4;
        let dst = y * width * 3;
        for (; src < rowEnd; src += 4, dst += 3) {
            out[dst] = raw[src + 2]!;
            out[dst + 1] = raw[src + 1]!;
            out[dst + 2] = raw[src]!;
        }
    }
    return { width, height, data: out };
};

interface ClippedRegion {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

export interface ScaledRegion {
    readonly width: number;
    readonly height: number;
    readonly shown: Pixels;
}

const clipRegion = (pixels: Pixels, rect: Rect): ClippedRegion => {
    const left = Math.max(0, Math.floor(rect.x));
    const top = Math.max(0, Math.floor(rect.y));
    const right = Math.min(pixels.width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(pixels.height, Math.ceil(rect.y + rect.height));
    if (right <= left || bottom <= top) {
        throw new DesktopError(`That region (${rect.x}, ${rect.y}, ${rect.width}×${rect.height}) is outside the screen.`);
    }
    return { left, top, right, bottom };
};

// The part of `pixels` inside `rect`, clipped to the image; a rect wholly outside it is refused.
export const crop = (pixels: Pixels, rect: Rect): Pixels => {
    const { left, top, right, bottom } = clipRegion(pixels, rect);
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
    readonly weights: Float64Array;
}

const contributions = (from: number, to: number): Contributions => {
    const ratio = from / to;
    const first = new Int32Array(to);
    const count = new Int32Array(to);
    const offset = new Int32Array(to);
    const weights = new Float64Array(to * (Math.ceil(ratio) + 2));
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

// Separable area-average downscale shrinking horizontally first into a single-row Float64 buffer:
// - each source row is shrunk once even when shared across two output rows,
// - consecutive identical UI rows reuse the cached shrunk row via a 3-byte reject + SIMD Buffer.compare,
// - flat vertical bands skip vertical multiply-adds altogether,
// - handles both 3-byte RGB and 4-byte LE BGRX as well as arbitrary source sub-rectangles without intermediate buffers.
const downscaleBuffer = (
    src: Uint8Array,
    srcOffset: number,
    srcRowStride: number,
    srcWidth: number,
    srcHeight: number,
    targetWidth: number,
    targetHeight: number,
    bgrx: boolean,
): Pixels => {
    const across = contributions(srcWidth, targetWidth);
    const down = contributions(srcHeight, targetHeight);
    const aFirst = across.first;
    const aCount = across.count;
    const aOff = across.offset;
    const aWeights = across.weights;
    const dFirst = down.first;
    const dCount = down.count;
    const dOff = down.offset;
    const dWeights = down.weights;

    const rowLen = targetWidth * 3;
    const rowBuf = new Float64Array(rowLen);
    const acc = new Float64Array(rowLen);
    const out = new Uint8Array(targetWidth * targetHeight * 3);
    const srcBuf = Buffer.from(src.buffer, src.byteOffset, src.byteLength);
    const compareBytes = srcWidth * (bgrx ? 4 : 3);
    const mid = compareBytes >> 1;
    const last = compareBytes > 0 ? compareBytes - 1 : 0;
    let cachedSy = -1;

    const isSameRow = (sy: number): boolean => {
        if (sy === cachedSy) {
            return true;
        }
        if (cachedSy < 0 || compareBytes === 0) {
            return false;
        }
        const rowStart = srcOffset + sy * srcRowStride;
        const prevStart = srcOffset + cachedSy * srcRowStride;
        return (
            src[rowStart] === src[prevStart] &&
            src[rowStart + mid] === src[prevStart + mid] &&
            src[rowStart + last] === src[prevStart + last] &&
            srcBuf.compare(srcBuf, prevStart, prevStart + compareBytes, rowStart, rowStart + compareBytes) === 0
        );
    };

    const shrinkSourceRow = (sy: number): void => {
        if (isSameRow(sy)) {
            cachedSy = sy;
            return;
        }
        cachedSy = sy;
        const rowStart = srcOffset + sy * srcRowStride;
        if (bgrx) {
            for (let x = 0, to = 0; x < targetWidth; x += 1, to += 3) {
                const xf = aFirst[x]!;
                const xc = aCount[x]!;
                const xo = aOff[x]!;
                let r = 0;
                let g = 0;
                let b = 0;
                for (let k = 0, at = rowStart + xf * 4; k < xc; k += 1, at += 4) {
                    const weight = aWeights[xo + k]!;
                    b += src[at]! * weight;
                    g += src[at + 1]! * weight;
                    r += src[at + 2]! * weight;
                }
                rowBuf[to] = r;
                rowBuf[to + 1] = g;
                rowBuf[to + 2] = b;
            }
        } else {
            for (let x = 0, to = 0; x < targetWidth; x += 1, to += 3) {
                const xf = aFirst[x]!;
                const xc = aCount[x]!;
                const xo = aOff[x]!;
                let r = 0;
                let g = 0;
                let b = 0;
                for (let k = 0, at = rowStart + xf * 3; k < xc; k += 1, at += 3) {
                    const weight = aWeights[xo + k]!;
                    r += src[at]! * weight;
                    g += src[at + 1]! * weight;
                    b += src[at + 2]! * weight;
                }
                rowBuf[to] = r;
                rowBuf[to + 1] = g;
                rowBuf[to + 2] = b;
            }
        }
    };

    for (let y = 0; y < targetHeight; y += 1) {
        const from = dFirst[y]!;
        const cnt = dCount[y]!;
        const off = dOff[y]!;
        shrinkSourceRow(from);
        let weightSum = dWeights[off]!;
        let k = 1;
        while (k < cnt && isSameRow(from + k)) {
            weightSum += dWeights[off + k]!;
            cachedSy = from + k;
            k += 1;
        }
        const dstRow = y * rowLen;
        if (k === cnt) {
            // All contributing source rows are identical, and their weights sum to 1: `rowBuf` is the final output row.
            for (let i = 0; i < rowLen; i += 1) {
                const value = rowBuf[i]!;
                out[dstRow + i] = value >= 254.5 ? 255 : (value + 0.5) | 0;
            }
            continue;
        }
        for (let i = 0; i < rowLen; i += 1) {
            acc[i] = rowBuf[i]! * weightSum;
        }
        for (; k < cnt; k += 1) {
            shrinkSourceRow(from + k);
            const wk = dWeights[off + k]!;
            for (let i = 0; i < rowLen; i += 1) {
                acc[i]! += rowBuf[i]! * wk;
            }
        }
        for (let i = 0; i < rowLen; i += 1) {
            const value = acc[i]!;
            out[dstRow + i] = value >= 254.5 ? 255 : (value + 0.5) | 0;
        }
    }
    return { width: targetWidth, height: targetHeight, data: out };
};

// Down to `width`×`height`, never up: a request at or above the source size answers the source.
export const downscale = (pixels: Pixels, width: number, height: number): Pixels => {
    if (width >= pixels.width && height >= pixels.height) {
        return pixels;
    }
    const targetWidth = Math.max(1, Math.min(width, pixels.width));
    const targetHeight = Math.max(1, Math.min(height, pixels.height));
    return downscaleBuffer(pixels.data, 0, pixels.width * 3, pixels.width, pixels.height, targetWidth, targetHeight, false);
};

// Crops `pixels` to `rect` and shrinks to `fit(clipped)` in one pass with no intermediate cropped RGB buffer.
export const downscaleRegion = (
    pixels: Pixels,
    rect: Rect,
    fit: (size: { readonly width: number; readonly height: number }) => { readonly width: number; readonly height: number },
): ScaledRegion => {
    const { left, top, right, bottom } = clipRegion(pixels, rect);
    const width = right - left;
    const height = bottom - top;
    const target = fit({ width, height });
    if (target.width >= width && target.height >= height) {
        return { width, height, shown: crop(pixels, rect) };
    }
    const targetWidth = Math.max(1, Math.min(target.width, width));
    const targetHeight = Math.max(1, Math.min(target.height, height));
    const shown = downscaleBuffer(pixels.data, (top * pixels.width + left) * 3, pixels.width * 3, width, height, targetWidth, targetHeight, false);
    return { width, height, shown };
};

// Converts and shrinks packed 32-bit LE BGRX straight into RGB Pixels, avoiding a full-res intermediate RGB buffer.
export const downscaleBgrx = (
    raw: Uint8Array,
    rawOffset: number,
    rowStride: number,
    srcWidth: number,
    srcHeight: number,
    width: number,
    height: number,
): Pixels => {
    if (width >= srcWidth && height >= srcHeight) {
        return bgrxToRgb(raw, rawOffset, rowStride, srcWidth, srcHeight);
    }
    const targetWidth = Math.max(1, Math.min(width, srcWidth));
    const targetHeight = Math.max(1, Math.min(height, srcHeight));
    return downscaleBuffer(raw, rawOffset, rowStride, srcWidth, srcHeight, targetWidth, targetHeight, true);
};
