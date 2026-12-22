import { DesktopViewMessageSchema, windowParam, windowRegion } from "./desktop-view.js";

/* What the sandbox desktop's view shows of one window, and what its socket reads. */

describe("a window's picture", () => {
    const screen = { width: 1280, height: 800 };

    it("is the window's inside where it lies wholly on the screen", () => {
        expect(windowRegion({ x: 51, y: 78, width: 300, height: 100 }, screen)).toEqual({ x: 51, y: 78, width: 300, height: 100, scale: 1 });
    });

    // libx264 refuses an odd width or height in yuv420p: the picture loses the window's last column or row instead.
    it("is even in both directions, a pixel short of an odd window", () => {
        expect(windowRegion({ x: 10, y: 10, width: 301, height: 99 }, screen)).toEqual({ x: 10, y: 10, width: 300, height: 98, scale: 1 });
    });

    it("is the part on the screen of a window hanging off any edge", () => {
        expect(windowRegion({ x: -40, y: -10, width: 200, height: 100 }, screen)).toEqual({ x: 0, y: 0, width: 160, height: 90, scale: 1 });
        expect(windowRegion({ x: 1200, y: 700, width: 300, height: 300 }, screen)).toEqual({ x: 1200, y: 700, width: 80, height: 100, scale: 1 });
        expect(windowRegion({ x: 0, y: 0, width: 1920, height: 1080 }, screen)).toEqual({ x: 0, y: 0, width: 1280, height: 800, scale: 1 });
    });

    // Something the encoder will take, rather than a 0×0 crop castd refuses.
    it("is still a 2×2 picture of a window wholly off the screen or of no size", () => {
        expect(windowRegion({ x: 2000, y: 2000, width: 100, height: 100 }, screen)).toEqual({ x: 1278, y: 798, width: 2, height: 2, scale: 1 });
        expect(windowRegion({ x: 100, y: 100, width: 0, height: 0 }, screen)).toEqual({ x: 100, y: 100, width: 2, height: 2, scale: 1 });
        expect(windowRegion({ x: -500, y: 10, width: 100, height: 100 }, screen)).toEqual({ x: 0, y: 10, width: 2, height: 100, scale: 1 });
    });
});

test("the window a view asks for is an X window id, or no window at all", () => {
    expect(windowParam(new URLSearchParams("ticket=t"))).toBeUndefined();
    expect(windowParam(new URLSearchParams("ticket=t&window=0x00400020"))).toBe("0x00400020");
    expect(windowParam(new URLSearchParams("window=4194336"))).toBe("4194336");
    expect(windowParam(new URLSearchParams("window="))).toBe("invalid");
    expect(windowParam(new URLSearchParams("window=-root"))).toBe("invalid");
    expect(windowParam(new URLSearchParams("window=0x4000201234"))).toBe("invalid");
});

test("only well-formed messages are read off the socket", () => {
    expect(DesktopViewMessageSchema.safeParse({ type: "control", driving: true }).success).toBe(true);
    expect(DesktopViewMessageSchema.safeParse({ type: "media" }).success).toBe(true);
    expect(DesktopViewMessageSchema.safeParse({ type: "control" }).success).toBe(false);
    // The owner's hands are on the media socket: a press sent here moves nothing.
    expect(DesktopViewMessageSchema.safeParse({ type: "mouse", action: "down", x: 1, y: 2, button: 0 }).success).toBe(false);
    expect(DesktopViewMessageSchema.safeParse({ type: "exec", command: "rm -rf /" }).success).toBe(false);
});
