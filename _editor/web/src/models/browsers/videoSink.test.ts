// The canvases live under two `v-if`s (the stage's `current?.running`, the picture's `kind === 'video'`), so the
// pane hands the sink `null` every time a browser stops or the picture path changes. Production caught this as
// "Cannot read properties of null (reading 'style')" from both `attach` and `close`.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { stillScale, videoSink } from "./videoSink";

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
