import { crc32, deflateSync } from "node:zlib";

// AN ICON OUT OF A WINDOWS PROGRAM AS A PNG (2026-12-31): the large ones are kept as PNGs already; the rest are bitmaps
// without their file header, rows from the bottom up, their height counted twice over for the one-bit mask that follows.

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const BITMAP_HEADER = 40;
const MOST_PIXELS_ACROSS = 512;

const chunk = (type: string, data: Buffer): Buffer => {
    const named = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const framed = Buffer.alloc(named.length + 8);
    framed.writeUInt32BE(data.length, 0);
    named.copy(framed, 4);
    framed.writeUInt32BE(crc32(named), named.length + 4);
    return framed;
};

const pngOf = (width: number, height: number, rgba: Buffer): Buffer => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    // Eight bits a channel: red, green, blue and alpha.
    header.set([8, 6], 8);
    const rows = Buffer.alloc(height * (width * 4 + 1));
    for (let y = 0; y < height; y += 1) {
        rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
    }
    return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
};

interface Bitmap {
    readonly bytes: Buffer;
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    // Where its colours, its rows and its mask begin, and how long a row of each of those is.
    readonly pixels: number;
    readonly stride: number;
    readonly mask: number;
    readonly maskStride: number;
}

const bitmapOf = (bytes: Buffer): Bitmap | undefined => {
    if (bytes.length < BITMAP_HEADER || bytes.readUInt32LE(0) !== BITMAP_HEADER || bytes.readUInt32LE(16) !== 0) {
        return undefined;
    }
    const width = bytes.readInt32LE(4);
    const height = bytes.readInt32LE(8) / 2;
    const depth = bytes.readUInt16LE(14);
    const sized = [width, height].every((side) => Number.isInteger(side) && side >= 1 && side <= MOST_PIXELS_ACROSS);
    if (!sized || ![1, 4, 8, 24, 32].includes(depth)) {
        return undefined;
    }
    const colours = depth > 8 ? 0 : bytes.readUInt32LE(32) || 1 << depth;
    const pixels = BITMAP_HEADER + colours * 4;
    // Rows are padded to four bytes, the mask's too.
    const stride = Math.ceil((width * depth) / 32) * 4;
    const mask = pixels + stride * height;
    return colours > 256 || bytes.length < mask ? undefined : { bytes, width, height, depth, pixels, stride, mask, maskStride: Math.ceil(width / 32) * 4 };
};

// The colour at `x` of the row starting at `row`, as blue, green, red.
const colourAt = ({ bytes, depth }: Bitmap, row: number, x: number): readonly number[] => {
    if (depth >= 24) {
        const at = row + x * (depth / 8);
        return [...bytes.subarray(at, at + 3)];
    }
    const byte = bytes[row + Math.floor((x * depth) / 8)] ?? 0;
    const at = BITMAP_HEADER + ((byte >> (8 - depth - ((x * depth) % 8))) & ((1 << depth) - 1)) * 4;
    return [...bytes.subarray(at, at + 3)];
};

const drawn = (bitmap: Bitmap, alphaAt: (row: number, maskRow: number, x: number) => number): Buffer => {
    const { width, height, pixels, stride, mask, maskStride } = bitmap;
    const rgba = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        const row = pixels + (height - 1 - y) * stride;
        const maskRow = mask + (height - 1 - y) * maskStride;
        for (let x = 0; x < width; x += 1) {
            const [blue = 0, green = 0, red = 0] = colourAt(bitmap, row, x);
            rgba.set([red, green, blue, alphaAt(row, maskRow, x)], (y * width + x) * 4);
        }
    }
    return rgba;
};

/** The icon as a PNG, or undefined for one kept in a way nothing here reads. Pure. */
export const iconPng = (icon: Buffer): Buffer | undefined => {
    if (icon.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return icon;
    }
    const bitmap = bitmapOf(icon);
    if (bitmap === undefined) {
        return undefined;
    }
    const { bytes, width, height, depth, pixels, mask } = bitmap;
    // Its own alpha where it has any: a 32-bit one from before alpha was used leaves it all zero, and its mask says what shows.
    const hasAlpha = depth === 32 && bytes.subarray(pixels, mask).some((byte, at) => at % 4 === 3 && byte > 0);
    const masked = (_row: number, maskRow: number, x: number): number => ((((bytes[maskRow + (x >> 3)] ?? 0) >> (7 - (x % 8))) & 1) === 1 ? 0 : 255);
    return pngOf(width, height, drawn(bitmap, hasAlpha ? (row, _maskRow, x) => bytes[row + x * 4 + 3] ?? 0 : masked));
};
