import { lookOf, type ShotLook, UNJUDGED } from "./shotLook";

// The picture's pixels. An engine with no way to decode onto a surface (jsdom has neither global) throws, which judgeShot takes as
// a picture it cannot judge.
const pixelsOf = async (blob: Blob, side: number | undefined): Promise<ImageData | undefined> => {
    const bitmap = await createImageBitmap(blob);
    try {
        const scale = side === undefined ? 1 : Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        const [width, height] = [Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale))];
        const context = new OffscreenCanvas(width, height).getContext(`2d`, { willReadFrequently: true });
        if (context === null) {
            return undefined;
        }
        context.drawImage(bitmap, 0, 0, width, height);
        return context.getImageData(0, 0, width, height);
    } finally {
        bitmap.close();
    }
};

/** A picture's look from its bytes, drawn inside `side` pixels first where it is not small already. One this engine cannot
 *  decode is as final as a refusal: asking again draws the same bytes. */
export const judgeShot = async (blob: Blob, side?: number): Promise<ShotLook> => {
    try {
        const pixels = await pixelsOf(blob, side);
        return pixels === undefined ? UNJUDGED : lookOf(pixels.data, pixels.width, pixels.height);
    } catch {
        return UNJUDGED;
    }
};
