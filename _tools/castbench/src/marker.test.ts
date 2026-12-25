import { frameDelta, latencyMs, MARKER, MARKER_HEIGHT, MARKER_WIDTH, markerClock, paintMarker, readMarkerPlane } from "./marker.js";

// A grey plane the marker is painted into at (20, 20), as a decoded frame's Y plane holds it.
const AT = 20;
const STRIDE = MARKER_WIDTH + 40;
const planeWith = (value: { frame: number; ms: number }): Uint8Array => {
    const plane = new Uint8Array(STRIDE * (MARKER_HEIGHT + 40)).fill(90);
    const fill = (x: number, y: number, size: number, white: boolean) => {
        for (let row = y; row < y + size; row++) {
            plane.fill(white ? 235 : 16, row * STRIDE + x, row * STRIDE + x + size);
        }
    };
    paintMarker(fill, value, AT, AT);
    return plane;
};

it("reads back what was painted, frame and clock wrapped to their bits", () => {
    expect(readMarkerPlane(planeWith({ frame: 4242, ms: 12_345_678 }), STRIDE, AT, AT)).toEqual({ frame: 4242, ms: 12_345_678 });
    expect(readMarkerPlane(planeWith({ frame: 0x10005, ms: 0x1000007 }), STRIDE, AT, AT)).toEqual({ frame: 5, ms: 7 });
});

it("refuses a torn read, whichever block it flipped", () => {
    for (let block = 0; block < MARKER.columns * MARKER.rows; block++) {
        const plane = planeWith({ frame: 7, ms: 1000 });
        const centre = (AT + (Math.floor(block / MARKER.columns) + 0.5) * MARKER.block) * STRIDE + AT + ((block % MARKER.columns) + 0.5) * MARKER.block;
        plane[centre] = plane[centre]! > 128 ? 16 : 235;
        expect(readMarkerPlane(plane, STRIDE, AT, AT)).toBeUndefined();
    }
});

it("a latency stays right across the 24-bit clock's wrap, either way round", () => {
    const wrap = 2 ** 24;
    expect(latencyMs(markerClock(1_790_000_000_123 - 37), 1_790_000_000_123)).toBe(37);
    expect(latencyMs(wrap - 5, wrap * 1000 + 20)).toBe(25);
    // Two processes reading the clock a hair apart: slightly negative, not 4.7 hours.
    expect(latencyMs(3, wrap * 1000 + wrap - 2)).toBe(-5);
});

it("frames count forward across the 16-bit wrap and backward as negative", () => {
    expect([frameDelta(65_534, 1), frameDelta(10, 7), frameDelta(5, 5)]).toEqual([3, -3, 0]);
});
