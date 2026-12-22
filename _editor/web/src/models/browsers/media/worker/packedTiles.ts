import type { BitmapLike, DecodeSeams } from "./decodeSeams";
import type { PackedTile, PictureRect } from "../mediaHeader";
import type { StripeVideo } from "./stripeVideo";

// CASTD'S EXACT PIXELS ACROSS A NETWORK (browser-wire's `packed`): PNG tiles of what has gone still, each drawn after
// the frames castd sent before it. The browser unpacks a tile off this thread, so a frame castd sent after it may be
// drawn first: what that frame drew is newer than the tile there, and is left out of it. Nothing ever waits for a tile.
// Each message is answered with `copied` once its tiles are on the picture, and how long that took from its coming: the
// rest of castd's wait for it was the link's, which is what castd paces them to.

export interface PackedTiles {
    // A packed message's tiles, which follow video frame `id`.
    readonly push: (id: number, tiles: readonly PackedTile[]) => void;
    // Video frame `id` drew there.
    readonly drew: (id: number, rects: readonly PictureRect[]) => void;
    // The stream starts over: what is still being unpacked is of a picture gone.
    readonly drop: () => void;
}

// Whether frame `id` came after frame `other`; ids are u32 and wrap.
const after = (id: number, other: number): boolean => id !== other && (id - other) >>> 0 < 0x8000_0000;

/** What is left of `rect` outside `hole`: itself, or up to four rectangles around it. */
export const outside = (rect: PictureRect, hole: PictureRect): readonly PictureRect[] => {
    const left = Math.max(rect.x, hole.x);
    const right = Math.min(rect.x + rect.width, hole.x + hole.width);
    const top = Math.max(rect.y, hole.y);
    const bottom = Math.min(rect.y + rect.height, hole.y + hole.height);
    if (right <= left || bottom <= top) {
        return [rect];
    }
    return [
        { x: rect.x, y: rect.y, width: rect.width, height: top - rect.y },
        { x: rect.x, y: top, width: left - rect.x, height: bottom - top },
        { x: right, y: top, width: rect.x + rect.width - right, height: bottom - top },
        { x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom },
    ].filter(({ width, height }) => width > 0 && height > 0);
};

interface Waiting {
    readonly id: number;
    readonly cameAt: number;
    // Where frames newer than these tiles have drawn since they came.
    readonly holes: PictureRect[];
}

export const packedTiles = (
    seams: Pick<DecodeSeams, `bitmap` | `now`>,
    video: Pick<StripeVideo, `after`>,
    io: {
        readonly draw: (tile: BitmapLike, at: PictureRect, parts: readonly PictureRect[]) => void;
        readonly copied: (id: number, heldMs: number) => void;
    },
): PackedTiles => {
    const waiting = new Set<Waiting>();

    const draw = (copy: Waiting, tiles: readonly PackedTile[], unpacked: readonly (BitmapLike | undefined)[]): void => {
        const current = waiting.delete(copy);
        for (const [at, bitmap] of unpacked.entries()) {
            const rect = tiles[at]?.rect;
            if (current && bitmap !== undefined && rect !== undefined) {
                io.draw(
                    bitmap,
                    rect,
                    copy.holes.reduce<readonly PictureRect[]>((parts, hole) => parts.flatMap((part) => outside(part, hole)), [rect]),
                );
            }
            bitmap?.close();
        }
        if (current) {
            io.copied(copy.id, seams.now() - copy.cameAt);
        }
    };

    return {
        push: (id, tiles) => {
            const copy: Waiting = { id, cameAt: seams.now(), holes: [] };
            waiting.add(copy);
            // allow(silent-catch): a tile the browser cannot unpack leaves the video's picture there, sharpened as before.
            const unpacked = Promise.all(tiles.map(({ png }) => seams.bitmap(png).catch(() => undefined)));
            video.after(id, () => void unpacked.then((bitmaps) => draw(copy, tiles, bitmaps)));
        },
        drew: (id, rects) => {
            for (const copy of waiting) {
                if (after(id, copy.id)) {
                    copy.holes.push(...rects);
                }
            }
        },
        drop: () => waiting.clear(),
    };
};
