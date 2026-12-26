// The box castd sizes its screen to carries the ratio of the window the stage is in, which for a popped-out pane is
// not the editor's own: read off that window, watched there, and asked again when the stage moves to another. So does
// the rate that window's display refreshes at, said with the box once it is known.
import "@intentic/testing/dom";
import type { FrameWindow } from "./displayRate";
import { type MediaBox, mediaSize, type StageWindow } from "./mediaSize";

const fakeWindow = (ratio: number) => ({
    view: {
        devicePixelRatio: ratio,
        // Its frames are never counted here: each test hands the rate it means.
        requestAnimationFrame: () => 0,
        matchMedia: () => ({ addEventListener: () => undefined, removeEventListener: () => undefined }),
    } satisfies StageWindow & { devicePixelRatio: number },
});

// A rate per window that the test settles when it likes.
const pendingRates = () => {
    const asked = new Map<FrameWindow, (hz: number | undefined) => void>();
    return {
        rate: (view: FrameWindow): Promise<number | undefined> => new Promise((resolve) => asked.set(view, resolve)),
        asked: () => asked.size,
        settle: async (view: FrameWindow, hz: number | undefined): Promise<void> => {
            asked.get(view)?.(hz);
            await Promise.resolve();
        },
    };
};

it("measures the rate of the window the stage moved to, and takes no late word from the one it left", async () => {
    const editor = fakeWindow(1);
    const popout = fakeWindow(1);
    let shown = editor;
    const rates = pendingRates();
    const sent: MediaBox[] = [];
    const size = mediaSize(
        (box) => sent.push(box),
        () => true,
        () => shown.view,
        rates.rate,
    );
    size.measured(800, 600);
    shown = popout;
    size.moved();
    expect(rates.asked()).toBe(2);
    await rates.settle(editor.view, 60);
    expect(sent.filter((box) => box.hz !== undefined)).toEqual([]);
    await rates.settle(popout.view, 144);
    expect(sent.at(-1)).toEqual({ width: 800, height: 600, scale: 1, hz: 144 });
    size.dispose();
});

it("asks castd no box until the socket may resize, whatever rate comes", async () => {
    const editor = fakeWindow(1);
    const rates = pendingRates();
    const sent: MediaBox[] = [];
    const size = mediaSize(
        (box) => sent.push(box),
        () => false,
        () => editor.view,
        rates.rate,
    );
    size.measured(800, 600);
    await rates.settle(editor.view, 60);
    expect(sent).toEqual([]);
    size.dispose();
});

it("gives a window its own size back, and asks the stage's again only when told to", async () => {
    const editor = fakeWindow(2);
    const sent: MediaBox[] = [];
    const size = mediaSize(
        (box) => sent.push(box),
        () => true,
        () => editor.view,
        async () => undefined,
    );
    size.measured(384, 640);
    size.give({ width: 1280, height: 880, scale: 1 });
    expect(sent).toEqual([
        { width: 384, height: 640, scale: 2 },
        { width: 1280, height: 880, scale: 1 },
    ]);
    // The same stage measured again asks nothing.
    size.measured(384, 640);
    expect(sent).toHaveLength(2);
    size.fresh();
    expect(sent.at(-1)).toEqual({ width: 384, height: 640, scale: 2 });
    size.dispose();
});
