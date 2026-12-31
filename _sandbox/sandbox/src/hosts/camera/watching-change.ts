import { sharp } from "../../seams/picture-library.js";

/* HOW MUCH OF THE PICTURE CHANGED (a watching session's `onChange`, schemas/camera.ts): each frame is shrunk to a small
   greyscale thumbnail, which averages the sensor's noise and JPEG's blocks away, and compared pixel by pixel with the
   thumbnail of the last frame the session kept; the change is the share of pixels that moved by more than a noise floor.
   0.02 is a person walking past a few metres away, 0.2 the lights going off. Comparing with the last KEPT frame rather
   than the previous one means a slow drift (the sun moving) is kept once it adds up, and a change is kept once. */

// The thumbnail's size: 4:3, small enough to compare a frame in well under a millisecond.
const SIGNATURE_WIDTH = 64;
const SIGNATURE_HEIGHT = 48;
// How far a thumbnail pixel moves (of 255) before it counts as changed: past noise and auto-exposure's small steps.
const PIXEL_FLOOR = 24;

export interface FrameSignature {
    readonly pixels: Uint8Array;
}

export interface FrameCompare {
    // A frame's thumbnail; undefined for one that does not decode (a frame cut short).
    readonly signature: (jpeg: Uint8Array) => Promise<FrameSignature | undefined>;
    // The share of the picture that changed between two thumbnails, 0 to 1.
    readonly change: (before: FrameSignature, after: FrameSignature) => number;
}

/** The share of thumbnail pixels that moved past the noise floor. Pure. */
const changeBetween = (before: FrameSignature, after: FrameSignature): number => {
    const count = Math.min(before.pixels.length, after.pixels.length);
    if (count === 0) {
        return 0;
    }
    let moved = 0;
    for (let index = 0; index < count; index += 1) {
        if (Math.abs((before.pixels[index] ?? 0) - (after.pixels[index] ?? 0)) > PIXEL_FLOOR) {
            moved += 1;
        }
    }
    return moved / count;
};

const signatureOf = async (jpeg: Uint8Array): Promise<FrameSignature | undefined> => {
    try {
        const pixels = await sharp(jpeg, { failOn: "error" }).resize(SIGNATURE_WIDTH, SIGNATURE_HEIGHT, { fit: "fill" }).greyscale().raw().toBuffer();
        return { pixels: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) };
    } catch {
        // a frame that does not decode has no signature; the session keeps its interval frames still
        return undefined;
    }
};

/** Thumbnails made with sharp. */
export const sharpCompare = (): FrameCompare => ({ signature: signatureOf, change: changeBetween });
