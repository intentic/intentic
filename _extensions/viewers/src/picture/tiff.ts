import * as UTIF from "utif2";

/* TIFF decoded in JavaScript (photopea's UTIF.js), so a .tif draws in every webview and not only in Safari, the one
   browser that decodes TIFF itself. Runs in the picture worker (tiffWorker.ts); the page runs it only where no worker can
   be built. */

// The compressions UTIF.js decodes: none, CCITT (Huffman, G3, G4: a fax or a scanned page), LZW, JPEG (old and new),
// deflate, PackBits. Anything else (a camera's raw codec, Thunderscan, LogLuv) is refused here rather than handed to
// UTIF.js, which logs a compression it doesn't know and answers a black picture.
const COMPRESSIONS: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946]);
// White- and black-is-zero, RGB, palette, CMYK and YCbCr: what UTIF.js turns into RGBA. CIE Lab and the rest are refused
// for the same reason.
const PHOTOMETRICS: ReadonlySet<number> = new Set([0, 1, 2, 3, 5, 6]);
// Past this the decoded picture alone is 160 MB of RGBA: a poster-sized scan is left to the next way of drawing it (the
// daemon's rendition fits it in 8192 px).
const MAX_PIXELS = 40_000_000;

export interface TiffPixels {
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8Array;
}

// What the worker hands back: a PNG where it could encode one (OffscreenCanvas), else the pixels for the page to encode.
export type TiffAnswer = { readonly type: `png`; readonly png: Blob } | ({ readonly type: `pixels` } & TiffPixels);

// "II*\0" little-endian or "MM\0*" big-endian. BigTIFF (43) is not decoded by UTIF.js, so it is not a TIFF here.
export const isTiff = (bytes: Uint8Array): boolean =>
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42);

const tag = (ifd: UTIF.IFD, id: number): number | undefined => {
    const value = ifd[`t${id}`];
    // The tags read here (size, compression, colour model) are numbers; a missing or empty one reads as NaN.
    const first = Array.isArray(value) ? Number(value[0]) : Number.NaN;
    return Number.isFinite(first) ? first : undefined;
};

// The first page, decoded to RGBA. A multi-page scan shows its first page; a camera's thumbnails hang off it as sub-IFDs
// and are never drawn. Throws for what isn't a TIFF, or is one this decoder would draw wrong.
export const decodeTiff = (buffer: ArrayBuffer): TiffPixels => {
    if (!isTiff(new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)))) {
        throw new Error(`not a TIFF`);
    }
    const pages = UTIF.decode(buffer);
    const page = pages.find((ifd) => tag(ifd, 256) !== undefined && tag(ifd, 257) !== undefined);
    const width = page === undefined ? undefined : tag(page, 256);
    const height = page === undefined ? undefined : tag(page, 257);
    if (page === undefined || width === undefined || height === undefined) {
        throw new Error(`the TIFF holds no picture`);
    }
    const compression = tag(page, 259) ?? 1;
    if (!COMPRESSIONS.has(compression)) {
        throw new Error(`TIFF compression ${compression} is not decoded here`);
    }
    // A JPEG-compressed page with an alpha channel beside its colours: UTIF.js drops the extra channel's count and reads the
    // colours misaligned. Rare (ImageMagick writes one), and refused for it.
    if ((compression === 6 || compression === 7) && page[`t338`] !== undefined) {
        throw new Error(`a JPEG TIFF with an alpha channel is not decoded here`);
    }
    const photometric = tag(page, 262);
    if (photometric !== undefined && !PHOTOMETRICS.has(photometric)) {
        throw new Error(`TIFF colour model ${photometric} is not decoded here`);
    }
    // UTIF.js's CMYK conversion reads 8-bit samples only; a 16-bit CMYK page would come out in wrong colours.
    if (photometric === 5 && tag(page, 258) !== 8) {
        throw new Error(`a CMYK TIFF deeper than 8 bits is not decoded here`);
    }
    if (width * height > MAX_PIXELS) {
        throw new Error(`a ${width} × ${height} TIFF is too large to decode here`);
    }
    UTIF.decodeImage(buffer, page);
    return { width, height, rgba: UTIF.toRGBA8(page) };
};

// The pixels as ImageData, over the same memory where it is a plain ArrayBuffer (it always is from UTIF.js).
const clamped = (rgba: Uint8Array): Uint8ClampedArray<ArrayBuffer> =>
    rgba.buffer instanceof ArrayBuffer ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength) : new Uint8ClampedArray(rgba);
const imageData = ({ width, height, rgba }: TiffPixels): ImageData => new ImageData(clamped(rgba), width, height);

// A PNG of the pixels, lossless, since a TIFF is as often a scanned page as a photograph. Undefined where this context
// has no OffscreenCanvas (an older WebKit), and the page encodes it instead.
const encodePng = async (pixels: TiffPixels): Promise<Blob | undefined> => {
    if (!(`OffscreenCanvas` in globalThis)) {
        return undefined;
    }
    const canvas = new OffscreenCanvas(pixels.width, pixels.height);
    const context = canvas.getContext(`2d`);
    if (context === null) {
        return undefined;
    }
    context.putImageData(imageData(pixels), 0, 0);
    return canvas.convertToBlob({ type: `image/png` });
};

// The page's encoder, for pixels a worker without OffscreenCanvas handed back.
export const encodePngOnPage = (pixels: TiffPixels): Promise<Blob> =>
    new Promise((resolve, reject) => {
        const canvas = document.createElement(`canvas`);
        canvas.width = pixels.width;
        canvas.height = pixels.height;
        const context = canvas.getContext(`2d`);
        if (context === null) {
            reject(new Error(`no canvas to draw the TIFF on`));
            return;
        }
        context.putImageData(imageData(pixels), 0, 0);
        canvas.toBlob((png) => (png === null ? reject(new Error(`the TIFF could not be encoded`)) : resolve(png)), `image/png`);
    });

// Decode and encode in one go, the worker's whole job.
export const tiffToPicture = async (buffer: ArrayBuffer): Promise<TiffAnswer> => {
    const pixels = decodeTiff(buffer);
    const png = await encodePng(pixels);
    return png === undefined ? { type: `pixels`, ...pixels } : { type: `png`, png };
};
