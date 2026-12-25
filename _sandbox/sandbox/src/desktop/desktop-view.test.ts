import { windowParam, windowRegion } from "./desktop-view.js";

/* What the sandbox desktop's view shows of one window of a 1280×800 screen, and which window it may be asked for. */

test.each([
    ["wholly on the screen", [51, 78, 300, 100], [51, 78, 300, 100]],
    // libx264 refuses an odd width or height in yuv420p: the picture loses the window's last column or row instead.
    ["of an odd size", [10, 10, 301, 99], [10, 10, 300, 98]],
    ["off the top left", [-40, -10, 200, 100], [0, 0, 160, 90]],
    ["off the bottom right", [1200, 700, 300, 300], [1200, 700, 80, 100]],
    ["bigger than the screen", [0, 0, 1920, 1080], [0, 0, 1280, 800]],
    // Something the encoder will take, rather than a 0×0 crop castd refuses.
    ["wholly past the bottom right", [2000, 2000, 100, 100], [1278, 798, 2, 2]],
    ["wholly past the left", [-500, 10, 100, 100], [0, 10, 2, 100]],
    ["of no size", [100, 100, 0, 0], [100, 100, 2, 2]],
] as const)("the picture of a window %s", (_where, [x, y, width, height], shown) => {
    const region = windowRegion({ x, y, width, height }, { width: 1280, height: 800 });
    expect([region.x, region.y, region.width, region.height, region.scale]).toEqual([...shown, 1]);
});

test.each([
    ["ticket=t", undefined],
    ["ticket=t&window=0x00400020", "0x00400020"],
    ["window=4194336", "4194336"],
    ["window=", "invalid"],
    ["window=-root", "invalid"],
    ["window=0x4000201234", "invalid"],
])("%s asks for the window %s", (query, window) => {
    expect(windowParam(new URLSearchParams(query))).toBe(window);
});
