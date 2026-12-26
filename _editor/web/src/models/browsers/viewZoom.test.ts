// Pinch-zooming the picture is a local magnifier: the point under the fingers stays under them, a picture larger than
// the stage never leaves a gap on it, and a pan at the edge hands back what it could not move.
import { TAP_ZOOM, viewZoom, zoomFrame, type ZoomFrame, zoomStyle, type ZoomState } from "./viewZoom";

const box = { left: 0, top: 0, width: 400, height: 300 };
const filled: ZoomFrame = { box, picture: box, stage: box };

const zoomed = (frame: ZoomFrame = filled) => {
    const states: ZoomState[] = [];
    const zoom = viewZoom((state) => states.push(state));
    zoom.lay(frame);
    return { zoom, states };
};

test("spreading the fingers to twice their gap doubles the view about the point between them", () => {
    const { zoom } = zoomed();
    zoom.begin(200, 150, 20);
    zoom.pinch(200, 150, 40);
    expect(zoom.state()).toEqual({ scale: 2, x: -200, y: -150 });
    expect(zoomStyle(zoom.state())).toEqual({ transform: `translate(-200px, -150px) scale(2)`, transformOrigin: `0 0` });
});

test("the view is kept covering the stage: a pinch at a corner cannot pull its edge inward", () => {
    const { zoom } = zoomed();
    zoom.begin(10, 10, 20);
    zoom.pinch(40, 40, 60);
    expect(zoom.state()).toEqual({ scale: 3, x: 0, y: 0 });
});

test("a pan moves a zoomed view and answers what the edge stopped", () => {
    const { zoom } = zoomed();
    zoom.begin(200, 150, 20);
    zoom.pinch(200, 150, 40);
    expect(zoom.pan(50, 0)).toEqual([0, 0]);
    // At x = -150 the view can move 150 more before its left edge shows.
    expect(zoom.pan(200, 0)).toEqual([50, 0]);
    expect(zoom.state().x).toBe(0);
});

test("a double tap magnifies about the spot tapped, and another puts the view back", () => {
    const { zoom } = zoomed();
    zoom.toggle(100, 100);
    expect(zoom.state()).toEqual({ scale: TAP_ZOOM, x: 100 - TAP_ZOOM * 100, y: 100 - TAP_ZOOM * 100 });
    zoom.toggle(300, 20);
    expect(zoom.state()).toEqual({ scale: 1, x: 0, y: 0 });
});

// A desktop on a phone held upright: as wide as the stage and far shorter, in its middle.
describe("a picture letterboxed on the stage", () => {
    const stage = { left: 0, top: 0, width: 400, height: 800 };
    const picture = { left: 0, top: 275, width: 400, height: 250 };

    test("stays in the middle while it fits, and gives the page every pixel up and down", () => {
        const { zoom } = zoomed({ box: stage, picture, stage });
        zoom.begin(200, 400, 20);
        zoom.pinch(200, 400, 40);
        // Twice as tall it is 500 of the stage's 800: 150 above it, 150 below.
        expect(zoom.state()).toEqual({ scale: 2, x: -200, y: -400 });
        expect(zoom.pan(-30, 40)).toEqual([0, 40]);
    });
});

// A phone's keyboard shortens the stage and not the picture.
describe("a stage shorter than the picture", () => {
    const short: ZoomFrame = { ...filled, stage: { ...box, height: 120 } };

    test("shows the spot typed at, and a finger reaches the rest", () => {
        const { zoom } = zoomed(short);
        zoom.show(200, 250);
        expect(zoom.state()).toEqual({ scale: 1, x: 0, y: -178 });
        expect(zoom.pan(0, -10)).toEqual([0, -8]);
        expect(zoom.pan(0, 500)).toEqual([0, 320]);
    });

    test("is back at rest once the stage has its height again", () => {
        const { zoom } = zoomed(short);
        zoom.show(200, 250);
        zoom.lay(filled);
        expect(zoom.state()).toEqual({ scale: 1, x: 0, y: 0 });
    });
});

test("where everything rests is read back out of the transformed boxes", () => {
    const state = { scale: 2, x: -200, y: -150 };
    const picture = { left: -200, top: 50, width: 800, height: 200 };
    expect(zoomFrame({ left: -200, top: -150, width: 800, height: 600 }, picture, box, state)).toEqual({
        box,
        picture: { left: 0, top: 100, width: 400, height: 100 },
        stage: box,
    });
});
