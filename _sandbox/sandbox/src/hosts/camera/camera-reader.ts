import { opt } from "../../opt.js";

/* ONE READER OF A CAMERA'S DEVICE STREAM (camera-stream.ts fans each stream out to its readers). Frames are never queued,
   here as on the computer (schemas/device-camera.ts): a reader holds the newest frame it has not taken yet, and a newer
   one replaces it, so a slow reader (a watching session comparing pictures, a browser on a thin link) gets the newest
   frame next and never holds up the stream or the other readers; the hole shows in `seq`. What the stream says of itself
   (started, paused, reconnecting, ended) is queued in order, the frame pending before it taken first, so nothing is
   read out of order and an end always comes last. */

// What every reader is handed, already in wall time at the computer (the hello's clock mapping).
export type CameraItem =
    // First: what the device stream is. Again after a reconnect if the camera came back at another size.
    | { readonly type: "start"; readonly label: string; readonly width: number; readonly height: number; readonly fps: number }
    // One whole JPEG, captured at wallMs; `seq` counts the computer's captured frames.
    | { readonly type: "frame"; readonly seq: number; readonly wallMs: number; readonly jpeg: Uint8Array; readonly width: number; readonly height: number }
    | { readonly type: "paused"; readonly wallMs: number }
    | { readonly type: "resumed"; readonly wallMs: number }
    // The device stream dropped and is being opened again; a `gap` follows once it is back.
    | { readonly type: "reconnecting"; readonly wallMs: number; readonly reason: string }
    | { readonly type: "gap"; readonly fromMs: number; readonly toMs: number; readonly reason: "reconnecting" }
    | { readonly type: "format-changed"; readonly width: number; readonly height: number; readonly fps: number }
    | { readonly type: "controls-changed" }
    | { readonly type: "end"; readonly reason: CameraEndReason; readonly message?: string };

export type CameraFrameItem = Extract<CameraItem, { type: "frame" }>;
export type CameraEndItem = Extract<CameraItem, { type: "end" }>;

// Why a reader ended: it closed itself, its camera's switch went off mid-stream (`revoked`) or was off (`refused`), the
// camera went away for good (`lost`), or the stream failed in a way a reconnect would not fix (`error`).
export type CameraEndReason = "closed" | "revoked" | "refused" | "lost" | "error";

export interface CameraSlot {
    // What the stream says of itself, queued in order after the frame pending.
    readonly push: (item: Exclude<CameraItem, CameraFrameItem>) => void;
    // The newest frame, replacing one not yet taken.
    readonly frame: (item: CameraFrameItem) => void;
    // The next item, undefined once the end was read; waits while there is nothing.
    readonly next: () => Promise<CameraItem | undefined>;
    // Ends the reader now: what is pending is dropped, and `next` answers the end.
    readonly finish: (reason: CameraEndReason, message?: string) => void;
    readonly ended: () => boolean;
    // Frames that were replaced before this reader took them.
    readonly skipped: () => number;
}

/** A reader's slot: a queue of the stream's own words, and the newest frame not yet taken. */
export const cameraSlot = (): CameraSlot => {
    const queue: CameraItem[] = [];
    let pending: CameraFrameItem | undefined;
    let skipped = 0;
    // The end went in (no more is taken), and was read (next answers undefined).
    let ending = false;
    let done = false;
    let wake: (() => void) | undefined;
    const poke = (): void => {
        const waiting = wake;
        wake = undefined;
        waiting?.();
    };
    const push = (item: Exclude<CameraItem, CameraFrameItem>): void => {
        if (ending) {
            return;
        }
        if (pending !== undefined) {
            queue.push(pending);
            pending = undefined;
        }
        queue.push(item);
        ending = item.type === "end";
        poke();
    };
    return {
        push,
        frame: (item) => {
            if (ending) {
                return;
            }
            if (pending !== undefined) {
                skipped += 1;
            }
            pending = item;
            poke();
        },
        next: async () => {
            for (;;) {
                const item = queue.shift() ?? pending;
                if (item !== undefined) {
                    if (item === pending) {
                        pending = undefined;
                    }
                    done ||= item.type === "end";
                    return item;
                }
                if (done) {
                    return undefined;
                }
                await new Promise<void>((resolve) => {
                    wake = resolve;
                });
            }
        },
        finish: (reason, message) => {
            if (ending) {
                return;
            }
            queue.length = 0;
            pending = undefined;
            push({ type: "end", reason, ...opt("message", message) });
        },
        ended: () => ending,
        skipped: () => skipped,
    };
};
