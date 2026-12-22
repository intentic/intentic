// compat(daemon<1.468.0): the picture on a window's own socket, from a daemon that did not have castd show every window
// (mediaPicture.ts has castd's). The demo's recorded windows play through it as well. One message a picture, its first
// byte saying what it is (browser-wire's BROWSER_FRAME_TAGS), and a stream is one of two kinds:
//
// Video: H.264 via WebCodecs' `VideoDecoder` (videoStream.ts) into a canvas, not a <video>/MSE: MSE buffers for smooth
// playback, which means lag between a click and the picture. A second canvas above it holds a sharp still of the settled
// page and shows until a frame the daemon did not mark quiet arrives, so text is sharp exactly while someone is reading
// it and the moving picture costs no scaling.
//
// Whole images: one per change, off a browser with no display, or a page the demo drew. Each is drawn over the last.

import { BROWSER_FRAME_TAGS } from "@intentic/sandbox-contract/browser-wire";
import { t } from "@intentic/ui/i18n";
import { reportClient } from "../../app/clientDiagnostics";
import { readEdgeColour } from "./edgeColour";
import { videoStream } from "./videoStream";

export { commonColour } from "./edgeColour";

const IMAGE_TYPES: ReadonlyMap<number | undefined, string> = new Map([
    [BROWSER_FRAME_TAGS.jpeg, `image/jpeg`],
    [BROWSER_FRAME_TAGS.webp, `image/webp`],
    [BROWSER_FRAME_TAGS.svg, `image/svg+xml`],
]);
const KEY_TAGS: ReadonlySet<number | undefined> = new Set([BROWSER_FRAME_TAGS.h264Key, BROWSER_FRAME_TAGS.h264KeyQuiet]);
const QUIET_TAGS: ReadonlySet<number | undefined> = new Set([BROWSER_FRAME_TAGS.h264KeyQuiet, BROWSER_FRAME_TAGS.h264DeltaQuiet]);

// A drawn page has no pixels of its own: painted at twice its size, it stays sharp in a larger pane or on a denser screen.
const DRAWN_SCALE = 2;

// Decoded by an <img>, since createImageBitmap takes no SVG.
const decodeImage = async (bytes: Uint8Array<ArrayBuffer>, type: string): Promise<HTMLImageElement> => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
    } finally {
        URL.revokeObjectURL(url);
    }
};

// Still pixels per picture pixel, read off the still itself: 1 from a daemon that photographs the display's own
// pixels, 2 from one older than that, which photographed at twice the CSS pixels (a scrollbar narrower than twice
// the picture, hence rounded). Never below 1, so a still a pixel narrower than the picture is not read as half scale.
export const stillScale = (still: { readonly width: number }, picture: { readonly width: number }): number =>
    picture.width > 0 ? Math.max(1, Math.round(still.width / picture.width)) : 1;

// What the pane hears from the sink besides an error.
export interface VideoSinkEvents {
    // The decoder lost the stream (a decode error closes it): only a fresh stream, with its own `ready`, paints again.
    readonly onLost?: () => void;
    // The video painted is now this many pixels: on the first frame and on every frame of another size.
    readonly onSize?: (width: number, height: number) => void;
    // A picture was drawn, or decoded under a still that shows it already.
    readonly onPicture?: () => void;
}

export interface VideoSink {
    // A fresh stream: video in the codec the daemon reports, or whole images with none. Safe to call again, a second
    // `ready` replaces rather than stacks.
    readonly configure: (codec: string | undefined) => void;
    // One picture as it came off the socket, its tag first.
    readonly take: (message: ArrayBuffer) => void;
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
const drawStill = (target: HTMLCanvasElement, under: HTMLCanvasElement, image: HTMLImageElement): void => {
    const scale = stillScale({ width: image.naturalWidth }, under);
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
    layer.drawImage(image, 0, 0);
    target.style.visibility = `visible`;
};

// The settled page's sharp still, laid over the video until it moves.
const stillLayer = () => {
    let canvas: HTMLCanvasElement | undefined;
    // Counts every painted motion; a still decoded across one is stale and is not shown.
    let motion = 0;
    // This browser cannot decode the stream: no still stands in for a picture that will never come.
    let refused = false;

    const hide = (): void => {
        if (canvas !== undefined) {
            canvas.style.visibility = `hidden`;
        }
    };

    return {
        hide,
        attach: (next: HTMLCanvasElement | undefined): void => {
            canvas = next;
            hide();
        },
        // A stream begins, or this browser refused it.
        stream: (state: `started` | `refused`): void => {
            refused = state === `refused`;
            hide();
        },
        // The picture is no longer the one a still was taken of.
        moved: (): void => {
            motion += 1;
            hide();
        },
        standing: (): boolean => canvas?.style.visibility === `visible`,
        show: async (bytes: Uint8Array<ArrayBuffer>, type: string, under: HTMLCanvasElement | undefined): Promise<void> => {
            const target = canvas;
            if (target === undefined || under === undefined || refused) {
                return;
            }
            const since = motion;
            const image = await decodeImage(bytes, type);
            // Unless the page moved while this decoded: then the still is of a picture already gone.
            if (since === motion && canvas === target && !refused) {
                drawStill(target, under, image);
            }
        },
    };
};

// The whole images of a stream with no video, each drawn over the last on the canvas `onto` answers.
const wholeImages = (onto: () => HTMLCanvasElement | undefined, onPicture: () => void) => {
    // The one shown, redrawn on a canvas that mounts after it, since a page that never changes sends no other; and which
    // one it was, so an image that decodes after a later one is dropped.
    let whole: { readonly image: HTMLImageElement; readonly scale: number } | undefined;
    let arrived = 0;
    let shown = 0;

    const draw = (): void => {
        const canvas = onto();
        if (canvas === undefined || whole === undefined) {
            return;
        }
        canvas.width = whole.image.naturalWidth * whole.scale;
        canvas.height = whole.image.naturalHeight * whole.scale;
        canvas.getContext(`2d`)?.drawImage(whole.image, 0, 0, canvas.width, canvas.height);
    };

    return {
        draw,
        show: async (bytes: Uint8Array<ArrayBuffer>, type: string, scale: number): Promise<void> => {
            arrived += 1;
            const mine = arrived;
            const image = await decodeImage(bytes, type);
            if (mine > shown) {
                shown = mine;
                whole = { image, scale };
                draw();
                onPicture();
            }
        },
        forget: (): void => {
            whole = undefined;
            shown = arrived;
        },
    };
};

export const videoSink = (onError: (message: string) => void, events: VideoSinkEvents = {}): VideoSink => {
    let canvas: HTMLCanvasElement | undefined;
    let context: CanvasRenderingContext2D | undefined;
    // The video's codec; undefined while the pictures are whole images.
    let codec: string | undefined;
    const still = stillLayer();
    const whole = wholeImages(
        () => canvas,
        () => events.onPicture?.(),
    );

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
            if (quiet && still.standing()) {
                return;
            }
            paint(frame);
            if (!quiet) {
                still.moved();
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
            still.stream(`refused`);
            // Said to the sandbox's browser diagnostics too: the pane's words reach only whoever is looking at it.
            reportClient(`browsers.videocast-refused`, reason, { level: `warn`, fields: { codec: codec ?? `` } });
            onError(t(`browsers.browserView.cannotDecode`, { reason }));
        },
    });

    return {
        configure: (next) => {
            codec = next;
            // A new stream is a new picture (a resize, another window); the still was of the old one.
            still.stream(`started`);
            whole.forget();
            if (codec === undefined) {
                stream.close();
            } else {
                stream.start(codec);
            }
        },
        take: (message) => {
            const [tag] = new Uint8Array(message, 0, Math.min(1, message.byteLength));
            const bytes = new Uint8Array(message).subarray(1);
            const image = IMAGE_TYPES.get(tag);
            if (image === undefined) {
                stream.push(bytes, KEY_TAGS.has(tag), QUIET_TAGS.has(tag));
                return;
            }
            const drawn = codec === undefined ? whole.show(bytes, image, tag === BROWSER_FRAME_TAGS.svg ? DRAWN_SCALE : 1) : still.show(bytes, image, canvas);
            // allow(silent-catch): an image this browser cannot read is one picture missed; the next is drawn over it.
            void drawn.catch(() => undefined);
        },
        dropStill: still.moved,
        edgeColour: () => (canvas === undefined ? undefined : edgeOf(canvas)),
        attach: (video, over) => {
            // Normalised here, the one door in: everything below reads "no canvas" as undefined, and a template ref
            // hands over null the moment its element unmounts.
            canvas = video ?? undefined;
            context = video?.getContext(`2d`) ?? undefined;
            still.attach(over ?? undefined);
            whole.draw();
        },
        close: () => {
            stream.close();
            still.hide();
            still.attach(undefined);
            whole.forget();
            canvas = undefined;
            context = undefined;
        },
    };
};
