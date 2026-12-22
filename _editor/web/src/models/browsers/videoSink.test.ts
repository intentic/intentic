// The canvases live under two `v-if`s (the stage's `current?.running`, the picture's `kind === 'video'`), so the
// pane hands the sink `null` every time a browser stops or the picture path changes. Production caught this as
// "Cannot read properties of null (reading 'style')" from both `attach` and `close`.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { commonColour, stillScale, videoSink } from "./videoSink";

const canvas = (): HTMLCanvasElement => document.createElement(`canvas`);

afterEach(() => unstubAllGlobals());

// Images whose decode the test finishes, each `size` wide and high: jsdom decodes none.
const heldImages = () => {
    const held: { readonly size: number; readonly finish: () => void }[] = [];
    stubGlobal(`URL`, { createObjectURL: () => `blob:picture`, revokeObjectURL: () => undefined });
    stubGlobal(
        `Image`,
        class {
            src = ``;
            naturalWidth = (held.length + 1) * 100;
            naturalHeight = (held.length + 1) * 100;
            decode(): Promise<void> {
                return new Promise((resolve) => held.push({ size: this.naturalWidth, finish: resolve }));
            }
        },
    );
    return held;
};

const tagged = (tag: number): ArrayBuffer => new Uint8Array([tag, 1, 2, 3]).buffer;
const JPEG = 0;
const WEBP = 1;
const H264_KEY = 3;

it("takes canvases that have gone, and still hides the one it has", () => {
    const sink = videoSink(() => undefined);
    const still = canvas();
    still.style.visibility = `visible`;

    sink.attach(canvas(), still);
    expect(still.style.visibility).toBe(`hidden`);

    still.style.visibility = `visible`;
    // What the pane's watcher sends the moment the picture's `v-if` goes false.
    expect(() => sink.attach(null, null)).not.toThrow();
    expect(() => sink.close()).not.toThrow();
    // Detached: the sink has let go of it rather than kept painting into a canvas no longer on the page.
    expect(still.style.visibility).toBe(`visible`);
});

it("paints nothing once its canvases are null", () => {
    const sink = videoSink(() => undefined);
    sink.attach(canvas(), canvas());
    sink.attach(null, null);
    expect(() => sink.take(tagged(WEBP))).not.toThrow();
    expect(() => sink.take(tagged(H264_KEY))).not.toThrow();
    expect(() => sink.take(new ArrayBuffer(0))).not.toThrow();
});

// A page that never changes sends one picture, which can decode before the pane has mounted anything to draw it on.
it("draws the last whole image on a canvas that mounts after it, and never an older one over a newer", async () => {
    const held = heldImages();
    let pictures = 0;
    const sink = videoSink(() => undefined, { onPicture: () => (pictures += 1) });
    sink.configure(undefined);
    sink.take(tagged(JPEG));
    sink.take(tagged(JPEG));
    held[1]!.finish();
    await waitFor(() => expect(pictures).toBe(1));
    const late = canvas();
    sink.attach(late);
    expect([late.width, late.height]).toEqual([200, 200]);

    held[0]!.finish();
    sink.take(tagged(JPEG));
    held[2]!.finish();
    await waitFor(() => expect(pictures).toBe(2));
    expect(late.width).toBe(300);
});

// The same bytes over video are the settled page's still: laid over the picture, never in its place.
it("keeps a still off the video's own canvas", async () => {
    const held = heldImages();
    stubGlobal(`VideoDecoder`, class {
        state = `unconfigured`;
        close(): void {}
    });
    const sink = videoSink(() => undefined);
    const [video, still] = [canvas(), canvas()];
    video.width = 100;
    sink.attach(video, still);
    sink.configure(`avc1.42C028`);
    sink.take(tagged(WEBP));
    held[0]!.finish();
    await waitFor(() => expect(still.width).toBe(100));
    expect(video.width).toBe(100);
});

// The still canvas is backed at the picture's shape times this; a wrong answer puts a sharp page in the top-left quarter
// of the picture, or a half-size one over it.
it("reads a still's scale off the still, for a daemon of either age", () => {
    const picture = { width: 1110 };
    // Today's daemon: the display's own pixels, scrollbar included.
    expect(stillScale({ width: 1110 }, picture)).toBe(1);
    // An unclipped still a pixel wider than the picture, which is always even.
    expect(stillScale({ width: 1111 }, { width: 1110 })).toBe(1);
    // An older daemon: twice the CSS pixels, clipped short of the scrollbar.
    expect(stillScale({ width: 2 * (1110 - 15) }, picture)).toBe(2);
    expect(stillScale({ width: 2220 }, picture)).toBe(2);
    // Nothing painted yet: no picture to measure against.
    expect(stillScale({ width: 2220 }, { width: 0 })).toBe(1);
});

// Picking another tab: the sharp still of the tab being left must not stand over the new one until its first frame.
it("drops the still at once when the picture is about to change wholesale", () => {
    const sink = videoSink(() => undefined);
    const still = canvas();
    sink.attach(canvas(), still);
    still.style.visibility = `visible`;
    sink.dropStill();
    expect(still.style.visibility).toBe(`hidden`);
});

// What fills the stage beside a picture smaller than it: the page's own background, or nothing where the edge has none.
it("reads a page's background off its edge, and none off an edge that is a picture", () => {
    const pixels = (...colours: (readonly [number, number, number])[]): Uint8ClampedArray =>
        new Uint8ClampedArray(colours.flatMap(([red, green, blue]) => [red, green, blue, 255]));
    const white = [255, 255, 255] as const;
    const nearWhite = [253, 254, 255] as const;
    const ink = [20, 20, 20] as const;
    // A white page with text running to its edge, and a video's noise on the white: still white.
    expect(commonColour(pixels(white, nearWhite, white, ink, nearWhite, white, ink, white))).toBe(`rgb(255 255 255)`);
    // Every sample its own colour, as a photograph's edge is: no background to extend.
    const photo = Array.from({ length: 16 }, (_, at) => [at * 16, 255 - at * 16, (at * 37) % 256] as const);
    expect(commonColour(pixels(...photo))).toBeUndefined();
    expect(commonColour(new Uint8ClampedArray())).toBeUndefined();
    // A canvas nothing has painted reads as transparent black, which is no page's background.
    expect(commonColour(new Uint8ClampedArray(64 * 4))).toBeUndefined();
});

it("reads no edge colour before a frame has painted", () => {
    const sink = videoSink(() => undefined);
    expect(sink.edgeColour()).toBeUndefined();
});
