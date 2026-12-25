import { regionOf, type WindowGeometry } from "./region.js";

// The grab region is arithmetic over what the page reports; wrong arithmetic is a picture of the toolbar, or a click
// that lands 87 px above where it was aimed, neither of which errors.

// What Chromium reports for a 1280×880 window at the screen's bottom-right corner; the toolbar measures 87 CSS px.
const GEOMETRY: WindowGeometry = { screenX: 1280, screenY: 720, outerWidth: 1280, outerHeight: 880, innerWidth: 1280, innerHeight: 793, dpr: 1 };

test.each<readonly [string, Partial<WindowGeometry>, object]>([
    ["is the viewport below the toolbar, at an even size, which the encoder needs", {}, { x: 1280, y: 807, width: 1280, height: 792, scale: 1 }],
    // A window that fits the screen at 2×: 1280×787 CSS px is 2560×1574 device px.
    ["is twice the pixels at a ratio of 2", { screenX: 0, screenY: 0, dpr: 2, outerHeight: 787, innerHeight: 700 }, { x: 0, y: 174, width: 2560, height: 1400, scale: 2 }],
    ["is clamped to the pixels there are past the right edge", { screenX: 2000 }, { x: 2000, width: 560 }],
    ["is clamped to the pixels there are past the bottom edge", { screenY: 1500 }, { y: 1587, height: 12 }],
    ["reads a ratio of zero as one", { dpr: 0 }, { scale: 1 }],
    ["reads a ratio that is no number as one", { dpr: Number.NaN }, { scale: 1 }],
])("a page's region on its display %s", (_case, over, region) => {
    expect(regionOf({ ...GEOMETRY, ...over }, { width: 2560, height: 1600 })).toMatchObject(region);
});
