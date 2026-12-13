// Decodes the daemon's H.264 stream (one WebSocket message per frame, videocast.ts) via WebCodecs' `VideoDecoder`
// into a canvas, not a <video>/MSE: MSE buffers for smooth playback, which means lag between a click and the
// picture. The daemon splits the stream and tags each message as keyframe or not; videoStream.ts decodes it.
//
// Two canvases, one picture: video paints into the lower one at the display's own pixels; a still of the settled
// page (stills.ts) paints into the upper one and shows until a frame the daemon did not mark quiet arrives, so text
// is sharp exactly while someone is reading it and the moving picture costs no scaling.

import { t } from "@intentic/ui/i18n";
import { reportClient } from "../../app/clientDiagnostics";
import { readEdgeColour } from "./edgeColour";
import { videoStream } from "./videoStream";

export { commonColour } from "./edgeColour";


// Still pixels per picture pixel, read off the still itself: 1 from a daemon that photographs the display's own
// pixels, 2 from one older than that, which photographed at twice the CSS pixels (a scrollbar narrower than twice
// the picture, hence rounded). Never below 1, so a still a pixel narrower than the picture is not read as half scale.
export const stillScale = (still: { readonly width: number }, picture: { readonly width: number }): number =>
    picture.width > 0 ? Math.max(1, Math.round(still.width / picture.width)) : 1;

// What the pane hears from the sink besides an error.
export interface VideoSinkEvents {
    // The decoder lost the stream (a decode error closes it): only a fresh stream, with its own `ready`, paints again.
    readonly onLost?: () => void;
    // The picture painted is now this many pixels: on the first frame and on every frame of another size.
    readonly onSize?: (width: number, height: number) => void;
    // A decoded frame was drawn, or decoded under a still that shows it already.
    readonly onPicture?: () => void;
}

export interface VideoSink {
    // Builds the decoder for the codec the daemon reports; safe to call again, a second `ready` replaces rather than
    // stacks.
    readonly configure: (codec: string) => void;
    // `quiet`: a frame showing nothing the still on screen does not; decoded, to keep the stream whole, not painted.
    readonly push: (bytes: Uint8Array, key: boolean, quiet: boolean) => void;
    // A sharp WebP of the page as it stands; shown over the video until the page moves.
    readonly still: (bytes: Uint8Array<ArrayBuffer>) => void;
    // The page's background as its right and bottom edges show it, for what shows beside a picture smaller than its
    // box; undefined before a frame paints, or for an edge with no one colour to it.
    readonly edgeColour: () => string | undefined;
    // The picture is about to change wholesale (another tab picked): the still of what was shown goes now, along with
    // one still decoding, rather than standing over the new tab until its first frame paints.
    readonly dropStill: () => void;
    // Where to paint; the canvases mount with the component and outlive it, so they connect here, not at
    // construction. `null` is what a template ref holds once its element unmounts, so it is a value this takes.
    readonly attach: (video: HTMLCanvasElement | null, still?: HTMLCanvasElement | null) => void;
    readonly close: () => void;
}

// Safari <16.4 and Firefox <130 can't decode video; there's no fallback, so saying so beats a black rectangle.
export const canDecodeVideo = (): boolean => typeof globalThis.VideoDecoder === `function`;

// A small canvas the edges are copied into to be read (edgeColour.ts). Made on first use, and shared, since a read is
// over before it returns.
let probe: CanvasRenderingContext2D | null | undefined;

const edgeOf = (source: HTMLCanvasElement): string | undefined => {
    probe ??= document.createElement(`canvas`).getContext(`2d`, { willReadFrequently: true });
    return probe === null ? undefined : readEdgeColour(source, probe);
};

// Paints a decoded still over the video (`under`) and shows it. Backed at the video's shape at the still's scale, not
// the still's own shape: a still can be a scrollbar narrower or a pixel taller than the picture, and a differently shaped
// canvas would letterbox out of line with it. A strip it leaves is transparent, showing the video beneath.
const drawStill = (target: HTMLCanvasElement, under: HTMLCanvasElement, bitmap: ImageBitmap): void => {
    const scale = stillScale(bitmap, under);
    const width = under.width * scale;
    const height = under.height * scale;
    if (target.width !== width || target.height !== height) {
        target.width = width;
        target.height = height;
    }
    const layer = target.getContext(`2d`);
    if (layer === null) {
        return;
    }
    layer.clearRect(0, 0, width, height);
    layer.drawImage(bitmap, 0, 0);
    target.style.visibility = `visible`;
};

export const videoSink = (onError: (message: string) => void, events: VideoSinkEvents = {}): VideoSink => {
    let canvas: HTMLCanvasElement | undefined;
    let context: CanvasRenderingContext2D | undefined;
    let stillCanvas: HTMLCanvasElement | undefined;
    // Counts every painted motion; a still decoded across one is stale and is not shown.
    let motion = 0;
    // This browser cannot decode the stream: no still stands in for a picture that will never come.
    let refused = false;
    let codec = ``;

    const hideStill = (): void => {
        if (stillCanvas !== undefined) {
            stillCanvas.style.visibility = `hidden`;
        }
    };

    const paint = (frame: globalThis.VideoFrame): void => {
        if (canvas === undefined) {
            return;
        }
        // Sized from the picture, not anything the client was told, so a resize can't leave stale scaling.
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
            context = canvas.getContext(`2d`) ?? undefined;
            events.onSize?.(canvas.width, canvas.height);
        }
        context?.drawImage(frame, 0, 0);
    };

    const draw = (frame: globalThis.VideoFrame, quiet: boolean): void => {
        events.onPicture?.();
        try {
            // A quiet frame under a standing still adds nothing; painting it would only blur the text back.
            if (quiet && stillCanvas?.style.visibility === `visible`) {
                return;
            }
            paint(frame);
            if (!quiet) {
                motion += 1;
                hideStill();
            }
        } finally {
            // A VideoFrame holds a decoder buffer until closed; leaking one stalls the decoder within a second.
            frame.close();
        }
    };

    const stream = videoStream({
        output: draw,
        lost: () => events.onLost?.(),
        refused: (reason) => {
            refused = true;
            hideStill();
            // Said to the sandbox's browser diagnostics too: the pane's words reach only whoever is looking at it.
            reportClient(`browsers.videocast-refused`, reason, { level: `warn`, fields: { codec } });
            onError(t(`browsers.browserView.cannotDecode`, { reason }));
        },
    });

    return {
        configure: (next) => {
            codec = next;
            refused = false;
            // A new stream is a new picture (a resize, another window); the still was of the old one.
            hideStill();
            if (!canDecodeVideo()) {
                stream.close();
                onError(t(`browsers.browserView.unsupported`));
                return;
            }
            stream.start(codec);
        },
        push: stream.push,
        still: (bytes) => {
            const target = stillCanvas;
            const under = canvas;
            if (target === undefined || under === undefined || refused) {
                return;
            }
            const since = motion;
            void createImageBitmap(new Blob([bytes], { type: `image/webp` }))
                .then((bitmap) => {
                    try {
                        // Unless the page moved while this decoded: then the still is of a picture already gone.
                        if (since === motion && stillCanvas === target && !refused) {
                            drawStill(target, under, bitmap);
                        }
                    } finally {
                        bitmap.close();
                    }
                })
                .catch(() => undefined);
        },
        dropStill: () => {
            motion += 1;
            hideStill();
        },
        edgeColour: () => (canvas === undefined ? undefined : edgeOf(canvas)),
        attach: (video, still) => {
            // Normalised here, the one door in: everything below reads "no canvas" as undefined, and a template ref
            // hands over null the moment its element unmounts.
            canvas = video ?? undefined;
            context = video?.getContext(`2d`) ?? undefined;
            stillCanvas = still ?? undefined;
            hideStill();
        },
        close: () => {
            stream.close();
            hideStill();
            canvas = undefined;
            context = undefined;
            stillCanvas = undefined;
        },
    };
};
