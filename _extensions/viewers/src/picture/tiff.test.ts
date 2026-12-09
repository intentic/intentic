import * as UTIF from "utif2";
import { decodeTiff, isTiff } from "./tiff";
import { pictureSteps } from "./pictureSteps";

// A 3 × 2 picture, red to blue, with one transparent pixel, written by UTIF.js's own (uncompressed) encoder.
const PIXELS = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255, 40, 50, 60, 255, 0, 0, 0, 0]);
const tiffOf = (rgba: Uint8Array, width: number, height: number): ArrayBuffer => UTIF.encodeImage(rgba, width, height);

describe(`decodeTiff`, () => {
    it(`decodes a TIFF's first page to the RGBA it holds`, () => {
        const decoded = decodeTiff(tiffOf(PIXELS, 3, 2));
        expect([decoded.width, decoded.height]).toEqual([3, 2]);
        expect([...decoded.rgba]).toEqual([...PIXELS]);
    });

    it(`refuses what isn't a TIFF, so the viewer moves on to another way of drawing it`, () => {
        expect(() => decodeTiff(new TextEncoder().encode(`GIF89a, not a TIFF`).buffer)).toThrow(`not a TIFF`);
        expect(() => decodeTiff(new ArrayBuffer(2))).toThrow(`not a TIFF`);
    });

    it(`refuses a picture too large to decode in the page rather than running it out of memory`, () => {
        expect(() => decodeTiff(tiffOf(PIXELS, 10_000, 10_000))).toThrow(`too large`);
    });

    it(`knows both byte orders by their first four bytes`, () => {
        expect(isTiff(new Uint8Array([0x49, 0x49, 42, 0]))).toBe(true);
        expect(isTiff(new Uint8Array([0x4d, 0x4d, 0, 42]))).toBe(true);
        expect(isTiff(new Uint8Array([0x49, 0x49, 43, 0]))).toBe(false);
    });
});

describe(`pictureSteps`, () => {
    it(`decodes a TIFF here before asking Safari or the daemon`, () => {
        expect(pictureSteps(`scans/page.tif`)).toEqual([`decode`, `original`, `rendition`]);
        expect(pictureSteps(`SCAN.TIFF`)).toEqual([`decode`, `original`, `rendition`]);
    });

    it(`hands a HEIC to the webview's own decoder, then to the daemon`, () => {
        expect(pictureSteps(`IMG_0001.HEIC`)).toEqual([`original`, `rendition`]);
        expect(pictureSteps(`photo.heif`)).toEqual([`original`, `rendition`]);
    });
});
