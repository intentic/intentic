import type { BitmapLike, Painter, Surface } from "./decodeSeams";
import { paintTile } from "./exactPicture";
import type { PictureRect } from "../mediaHeader";

// EXACT TILES OVER A VIDEO TRACK. A track's pictures go to the page's `<video>` and never through this worker, so
// castd's exact pixels (packedTiles.ts) lie over it, on a canvas of their own that is clear wherever the video shows.
// castd says where each frame it puts on the track changes the picture, ahead of the frame, and the tiles go from there
// at once: the video under them holds the whole picture at every moment, a little less sharp, so a tile let go of early
// shows what was there, and none is ever left over something newer.

export interface ExactOverlay {
    readonly attach: (surface: Surface | undefined) => void;
    // The pictures ride a track of this size now, or no longer do. Either way nothing is exact yet.
    readonly start: (size: { readonly width: number; readonly height: number } | undefined) => void;
    readonly on: () => boolean;
    readonly tile: (tile: BitmapLike, at: PictureRect, parts: readonly PictureRect[]) => void;
    readonly uncover: (rects: readonly PictureRect[]) => void;
}

export const exactOverlay = (): ExactOverlay => {
    let surface: Surface | undefined;
    let painter: Painter | undefined;
    let size: { readonly width: number; readonly height: number } | undefined;

    // Setting a canvas's size clears it, whether or not it changed.
    const clear = (): void => {
        if (surface !== undefined) {
            surface.width = size?.width ?? 1;
            surface.height = size?.height ?? 1;
        }
    };

    return {
        attach: (next) => {
            surface = next;
            painter = next?.getContext(`2d`) ?? undefined;
            clear();
        },
        start: (next) => {
            size = next;
            clear();
        },
        on: () => size !== undefined,
        tile: (tile, at, parts) => {
            if (painter !== undefined && size !== undefined) {
                paintTile(painter, tile, at, parts);
            }
        },
        uncover: (rects) => {
            for (const { x, y, width, height } of rects) {
                painter?.clearRect(x, y, width, height);
            }
        },
    };
};
