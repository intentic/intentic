import type { BitmapLike, DecodeSeams, FrameLike, Painter } from "./decodeSeams";
import type { ExactCopy, PictureRect } from "../mediaHeader";
import type { DecodedStripe } from "./stripeVideo";

// AN EXACT PICTURE. A media socket that asked for one (MEDIA_LOSSLESS_QUERY, MEDIA_PACKED_QUERY) gets each video frame
// clipped to the parts of its picture that are not exact yet, and, once a part of the screen is still, castd's exact
// pixels of it: as they are where the viewer runs on castd's own computer, packed across a network (packedTiles.ts). A
// clipped frame's stripes are each drawn only where they meet a clip; an exact copy is drawn as castd read it off its
// screen.

/** Where a stripe meets a clip: the rows and columns to copy, at (sx, sy) in the stripe and (dx, dy) in the picture. */
export interface StripePart {
    readonly sx: number;
    readonly sy: number;
    readonly dx: number;
    readonly dy: number;
    readonly width: number;
    readonly height: number;
}

/**
 * The part of a decoded stripe, `width` × `height` at row `top` of the picture, that lies inside `clip`; undefined when
 * none does (a clip elsewhere, or an empty one).
 */
export const stripePart = (clip: PictureRect, top: number, width: number, height: number): StripePart | undefined => {
    const left = Math.max(clip.x, 0);
    const right = Math.min(clip.x + clip.width, width);
    const upper = Math.max(clip.y, top);
    const lower = Math.min(clip.y + clip.height, top + height);
    if (right <= left || lower <= upper) {
        return undefined;
    }
    return { sx: left, sy: upper - top, dx: left, dy: upper, width: right - left, height: lower - upper };
};

/**
 * What draws a decoded stripe: all of it at its top row, or where castd clipped its frame only the parts inside the
 * clips, at the same place. Undefined when every clip misses the stripe, which then changes nothing on the canvas.
 */
export const stripePainter = ({ frame, top, clip }: DecodedStripe): ((painter: Painter) => void) | undefined => {
    if (clip === undefined) {
        return (painter) => painter.drawImage(frame, 0, top);
    }
    const parts = clip.flatMap((rect) => stripePart(rect, top, frame.displayWidth, frame.displayHeight) ?? []);
    return parts.length === 0
        ? undefined
        : (painter) => {
              for (const { sx, sy, dx, dy, width, height } of parts) {
                  painter.drawImage(frame, sx, sy, width, height, dx, dy, width, height);
              }
          };
};

/** castd's pixels (B, G, R, unused) as an ImageData's (R, G, B, A), every one opaque. */
export const bgrxToRgba = (pixels: Uint8Array): Uint8ClampedArray<ArrayBuffer> => {
    const rgba = new Uint8ClampedArray(pixels.byteLength - (pixels.byteLength % 4));
    for (let at = 0; at < rgba.length; at += 4) {
        rgba[at] = pixels[at + 2] ?? 0;
        rgba[at + 1] = pixels[at + 1] ?? 0;
        rgba[at + 2] = pixels[at] ?? 0;
        rgba[at + 3] = 255;
    }
    return rgba;
};

// Draws the copy as a VideoFrame of its own pixels, which the browser draws without converting them on this thread;
// false where it makes no such frame.
const drawAsFrame = (painter: Painter, copy: ExactCopy, seams: Pick<DecodeSeams, `bgrxFrame`>): boolean => {
    let frame: FrameLike | undefined;
    try {
        frame = seams.bgrxFrame(copy.pixels, copy.rect.width, copy.rect.height);
        painter.drawImage(frame, copy.rect.x, copy.rect.y);
        return true;
    } catch {
        // allow(silent-catch): a browser with no BGRX VideoFrame takes the copy as ImageData instead.
        return false;
    } finally {
        frame?.close();
    }
};

/** Draws castd's exact copy of a rectangle where it belongs. */
export const paintExact = (painter: Painter, copy: ExactCopy, seams: Pick<DecodeSeams, `bgrxFrame` | `imageData`>): void => {
    const { x, y, width, height } = copy.rect;
    if (width === 0 || height === 0 || drawAsFrame(painter, copy, seams)) {
        return;
    }
    painter.putImageData(seams.imageData(bgrxToRgba(copy.pixels), width, height), x, y);
};

/** Draws an unpacked tile that sits at `at` in the picture, only inside `parts` of the picture. */
export const paintTile = (painter: Painter, tile: BitmapLike, at: PictureRect, parts: readonly PictureRect[]): void => {
    for (const { x, y, width, height } of parts) {
        painter.drawImage(tile, x - at.x, y - at.y, width, height, x, y, width, height);
    }
};

/** What draws castd's exact pixels, raw and as tiles, on the painter `on` answers; nothing while it answers none. */
export const exactPainters = (on: () => Painter | undefined, seams: Pick<DecodeSeams, `bgrxFrame` | `imageData`>) => ({
    exact: (copy: ExactCopy): void => {
        const painter = on();
        return painter === undefined ? undefined : paintExact(painter, copy, seams);
    },
    tile: (tile: BitmapLike, at: PictureRect, parts: readonly PictureRect[]): void => {
        const painter = on();
        return painter === undefined ? undefined : paintTile(painter, tile, at, parts);
    },
});
