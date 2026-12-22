import type { BrowserContext, Page } from "playwright";

// Where a page's viewport is on its X display: the rectangle a castd nobody watches crops to for an agent's screenshot or
// recording (agent-capture.ts, agent-recording.ts). Read off the page, never assumed: the toolbar's height moves with
// Chromium versions and the device scale factor, and a popup window wears a different chrome from a tab's.

// Device pixels on the display; `scale` is device pixels per CSS pixel.
export interface Region {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly scale: number;
}

// What the page reports about its own window, in CSS px: the window's origin on the screen, its outer and inner
// (viewport) size, and the scale factor. `outer − inner` is the chrome, drawn above the viewport and nowhere else.
export interface WindowGeometry {
    readonly screenX: number;
    readonly screenY: number;
    readonly outerWidth: number;
    readonly outerHeight: number;
    readonly innerWidth: number;
    readonly innerHeight: number;
    readonly dpr: number;
}

export interface Screen {
    readonly width: number;
    readonly height: number;
}

// Narrower than this and a page lays out as a phone.
const MIN_VIEWPORT = 320;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
// libx264 refuses an odd width or height in yuv420p, so a region is always even, shrunk by a pixel where it isn't.
const even = (value: number): number => value - (value % 2);

const scaleOf = (geometry: WindowGeometry): number => (Number.isFinite(geometry.dpr) && geometry.dpr > 0 ? geometry.dpr : 1);

// The viewport rectangle on the display, clamped to the screen: a window hanging off an edge has no pixels there to
// grab.
export const regionOf = (geometry: WindowGeometry, screen: Screen): Region => {
    const scale = scaleOf(geometry);
    const chromeHeight = Math.max(0, geometry.outerHeight - geometry.innerHeight);
    const x = clamp(Math.round(geometry.screenX * scale), 0, screen.width - 2);
    const y = clamp(Math.round((geometry.screenY + chromeHeight) * scale), 0, screen.height - 2);
    const width = clamp(Math.round(geometry.innerWidth * scale), 2, screen.width - x);
    const height = clamp(Math.round(geometry.innerHeight * scale), 2, screen.height - y);
    return { x, y, width: even(width), height: even(height), scale };
};

export const regionsEqual = (left: Region, right: Region): boolean =>
    left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height && left.scale === right.scale;

// Read off the page itself; undefined mid-navigation or once the page is gone.
export const readRegion = async (page: Page, screen: Screen): Promise<Region | undefined> => {
    const geometry = await page
        .evaluate(() => ({
            screenX: window.screenX,
            screenY: window.screenY,
            outerWidth: window.outerWidth,
            outerHeight: window.outerHeight,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            dpr: window.devicePixelRatio,
        }))
        .catch(() => undefined);
    return geometry === undefined ? undefined : regionOf(geometry, screen);
};

// A window a page opened (window.open with features) lands wherever Chromium puts it on a display with no window
// manager, at whatever size it asked for: placed over its opener's window instead, so it shows as a sheet over the
// page and is grabbed where the viewer is looking. A page with no opener is a tab, already in a placed window.
export const placeWindow = async (context: BrowserContext, page: Page): Promise<void> => {
    const opener = await page.opener().catch(() => null);
    if (opener === null) {
        return;
    }
    const [own, over] = await Promise.all([context.newCDPSession(page), context.newCDPSession(opener)]);
    try {
        const [mine, theirs] = await Promise.all([own.send("Browser.getWindowForTarget"), over.send("Browser.getWindowForTarget")]);
        if (mine.windowId === theirs.windowId) {
            return;
        }
        // CDP types every bound as optional; a window always has all four.
        const { left = 0, top = 0, width = MIN_VIEWPORT, height = MIN_VIEWPORT } = theirs.bounds;
        await own.send("Browser.setWindowBounds", { windowId: mine.windowId, bounds: { left, top, width, height, windowState: "normal" } });
    } finally {
        await Promise.all([own.detach().catch(() => undefined), over.detach().catch(() => undefined)]);
    }
};
