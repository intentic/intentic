import { createHmac } from "node:crypto";
import { pollUntil } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { z } from "zod";
import sharp from "sharp";
import { configureCastd, ensureCastd, stopCastd } from "../media/castd.js";
import { answering, castAnswer, FAKE_KEY, fakeCastd, GEOMETRY_SCREEN } from "../media/castd.testing.js";
import { CAST_SCREEN_HEIGHT, CAST_SCREEN_WIDTH, type Display } from "./display.js";
import { CASTD_SILENT, type LiveView, type LiveViewOptions, NO_CASTD, refuseWithoutMedia, type Sink, startLiveView } from "./live-view.js";

// The handoff: a window castd serves gets `media {path, token, expiresAt}` on its browser view socket and no picture
// there, a token castd will take, and a fresh one whenever castd starts again. A window castd cannot serve is refused in
// words, with nothing sent.

// A browser's display as the daemon starts it, whose castd says it publishes its scale itself (no xsettingsd here).
const DISPLAY: Display = { name: ":122", width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT };
const GEOMETRY = { ...GEOMETRY_SCREEN, xsettings: true };

// A browser with no pages yet: the view follows none.
const noPages = (): BrowserContext => {
    const context: BrowserContext = unstubbed<BrowserContext>("context", { pages: () => [], on: () => context, off: () => context });
    return context;
};

const noFront = { page: () => undefined, watch: () => () => undefined };

// One page in a window Chromium reports as `state`, and what was sent to its DevTools session.
const onePageIn = (state: "normal" | "fullscreen") => {
    const sent: { method: string; params?: unknown }[] = [];
    const session: CDPSession = unstubbed<CDPSession>("session", {
        // SAFETY: the view asks only these three of the session, each answered as CDP answers it.
        send: (async (method: string, params?: unknown) => {
            sent.push({ method, params });
            return method === "Browser.getWindowForTarget" ? { windowId: 7, bounds: { left: 2300, top: 1618, width: 1540, height: 782, windowState: state } } : {};
        }) as CDPSession["send"],
        on: () => session,
        off: () => session,
        detach: async () => undefined,
    });
    const page = unstubbed<Page>("page", { isClosed: () => false });
    const context: BrowserContext = unstubbed<BrowserContext>("context", { pages: () => [page], on: () => context, off: () => context, newCDPSession: async () => session });
    return { context, page, sent };
};

interface Claims {
    readonly s: string;
    readonly exp: number;
    readonly ro: boolean;
    readonly iat?: number;
}

// The claims a token carries, once its MAC is checked the way castd checks it.
const verified = (token: string): Claims => {
    const [payload = "", mac = ""] = token.split(".");
    const bytes = Buffer.from(payload, "base64url");
    expect(createHmac("sha256", FAKE_KEY).update(bytes).digest("base64url")).toBe(mac);
    const claims: Claims = JSON.parse(bytes.toString("utf8"));
    return claims;
};

// What a viewer's socket was sent: text as it is, and any binary message (a picture) as a marker.
interface RecordingSink {
    readonly sent: string[];
    readonly send: (data: string | Uint8Array<ArrayBuffer>) => void;
}

const sinkOf = (): RecordingSink => {
    const sent: string[] = [];
    return { sent, send: (data) => sent.push(data instanceof Uint8Array ? "<binary>" : data) };
};

const MediaSchema = z.object({ type: z.literal("media"), path: z.string(), token: z.string(), expiresAt: z.number() });

const mediaAt = (sink: RecordingSink, index: number): z.infer<typeof MediaSchema> => MediaSchema.parse(JSON.parse(sink.sent[index] ?? "{}"));

// A view that opened, failing the test with the refusal where it did not.
const opened = async (context: BrowserContext, key: string, display: Display, sink: Sink, options: LiveViewOptions): Promise<LiveView> => {
    const view = await startLiveView(context, key, display, sink, options);
    if ("refusal" in view) {
        throw new Error(view.refusal);
    }
    return view;
};

describe("startLiveView", () => {
    test("a window castd serves is handed its media socket, and this socket carries no picture", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        const sink = sinkOf();
        const view = await opened(noPages(), "handoff@example.com", DISPLAY, sink, { front: noFront });
        expect(sink.sent).toHaveLength(1);
        const { token, path } = mediaAt(sink, 0);
        expect(path).toMatch(/^\/system\/browser-media\/cast-handoff_example_com-[0-9a-f]{8}$/u);
        expect(verified(token)).toMatchObject({ s: path.split("/").at(-1), ro: false });
        // Pointer and keys are castd's now: one sent here is dropped, answered with nothing.
        await view.input({ type: "mouse", action: "down", x: 10, y: 10, button: 0 });
        await view.input({ type: "key", key: "a" });
        expect(sink.sent).toHaveLength(1);
        // A viewer whose token lapsed asks for a fresh one, and gets it at once.
        await view.input({ type: "media" });
        expect(sink.sent).toHaveLength(2);
        expect(mediaAt(sink, 1).path).toBe(path);
        // The window is castd's screen, never cut from it, even with no page to read.
        expect(fake.children[0]?.args).not.toContain("--crop");
        await view.stop();
        stopCastd("handoff@example.com");
    });

    test("a viewer who may only watch gets a read-only token", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        const sink = sinkOf();
        const view = await opened(noPages(), "watcher@example.com", DISPLAY, sink, { front: noFront, readOnly: true });
        expect(verified(mediaAt(sink, 0).token).ro).toBe(true);
        await view.stop();
        stopCastd("watcher@example.com");
    });

    test("castd starting afresh hands the viewer a fresh token at once, since its socket went with the last one", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        const sink = sinkOf();
        const view = await opened(noPages(), "restart@example.com", DISPLAY, sink, { front: noFront });
        fake.children[0]?.exit(101);
        // castd's backoff floor is half a second; this only bounds the wait.
        expect(await pollUntil(() => sink.sent.length === 2, { intervalMs: 20, timeoutMs: 5_000 })).toBe(true);
        expect(mediaAt(sink, 1).path).toBe(mediaAt(sink, 0).path);
        await view.stop();
        stopCastd("restart@example.com");
    });

    test("a window whose display came back on another number is served by a castd on that display, not the dead one's", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        const first = await opened(noPages(), "moved@example.com", DISPLAY, sinkOf(), { front: noFront });
        await first.stop();
        // Its X server died and was not released: the key's next display took the next free number.
        const second = await opened(noPages(), "moved@example.com", { ...DISPLAY, name: ":121" }, sinkOf(), { front: noFront });
        expect(fake.children.at(-1)?.args).toContain(":121");
        expect(fake.children.filter((child) => fake.live.has(child.pid))).toHaveLength(1);
        await second.stop();
        stopCastd("moved@example.com");
    });

    test("a castd left cropping a cast screen is replaced by one serving the screen, not kept exiting on a crop off it", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        // A turn recorded while nobody watched crops castd to where the window sat (browser-prepare.ts), which can be past the
        // edge of the screen a view's castd has shrunk since (2026-12-09).
        ensureCastd({ key: "wedged@example.com", display: DISPLAY.name, framing: { kind: "crop", rect: { x: 2300, y: 1618, width: 1540, height: 782 } } });
        const view = await opened(noPages(), "wedged@example.com", DISPLAY, sinkOf(), { front: noFront });
        expect(fake.children[0]?.args).toContain("--crop");
        expect(fake.children.at(-1)?.args).not.toContain("--crop");
        expect(fake.children.filter((child) => fake.live.has(child.pid))).toHaveLength(1);
        expect(fake.live.has(fake.children.at(-1)?.pid ?? -1)).toBe(true);
        await view.stop();
        stopCastd("wedged@example.com");
    });

    test("a kiosk found out of fullscreen when its view opens is put back, whatever left it so", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        const { context, page, sent } = onePageIn("normal");
        const view = await opened(context, "unfull@example.com", DISPLAY, sinkOf(), { front: { page: () => page, watch: () => () => undefined } });
        expect(fake.children[0]?.args).not.toContain("--crop");
        expect(await pollUntil(() => sent.some((call) => call.method === "Browser.setWindowBounds"), { intervalMs: 10, timeoutMs: 5_000 })).toBe(true);
        expect(sent.find((call) => call.method === "Browser.setWindowBounds")?.params).toEqual({ windowId: 7, bounds: { windowState: "fullscreen" } });
        await view.stop();
        stopCastd("unfull@example.com");
    });

    test("what a person points at is that share of castd's picture, at its own pixels, kept inside it", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        // A picture twice the size the viewer measured it at, its right half blue.
        const blue = await sharp({ create: { width: 100, height: 80, channels: 3, background: "#0000ff" } }).png().toBuffer();
        const png = await sharp({ create: { width: 200, height: 80, channels: 3, background: "#ff0000" } }).composite([{ input: blue, left: 100, top: 0 }]).png().toBuffer();
        fake.answers.set("GET /screenshot", castAnswer(200, png));
        configureCastd(fake.deps);
        const view = await opened(noPages(), "pointed@example.com", DISPLAY, sinkOf(), { front: noFront });
        const still = await view.capture({ x: 60, y: 10, width: 30, height: 20 }, { width: 100, height: 40 });
        expect(still?.mime).toBe("image/webp");
        const { data, info } = await sharp(still?.bytes).raw().toBuffer({ resolveWithObject: true });
        expect([info.width, info.height]).toEqual([60, 40]);
        expect((data[2] ?? 0) - (data[0] ?? 0)).toBeGreaterThan(200);
        // Past the picture's edge: what is left of it there, two pixels at least.
        const edge = await sharp((await view.capture({ x: 99, y: 39, width: 50, height: 50 }, { width: 100, height: 40 }))?.bytes).metadata();
        expect([edge.width, edge.height]).toEqual([2, 2]);
        await view.stop();
        stopCastd("pointed@example.com");
    });

    test("a view out of sight asks nothing about its screen, and asks at once when it is seen again", async () => {
        const fake = fakeCastd();
        answering(fake, GEOMETRY);
        configureCastd(fake.deps);
        // Opened on the real clock, since opening runs real commands, and hidden before the clock is the test's.
        const view = await opened(noPages(), "hidden@example.com", DISPLAY, sinkOf(), { front: noFront });
        await view.input({ type: "pause" });
        const reads = async (during: () => Promise<unknown>): Promise<number> => {
            const before = fake.asked.length;
            await during();
            return fake.asked.slice(before).filter(({ path }) => path === "/geometry").length;
        };
        jest.useFakeTimers();
        try {
            for (let round = 0; round < 2; round += 1) {
                expect(await reads(() => view.input({ type: "resume" }))).toBe(1);
                expect(await reads(() => advanceTimersByTimeAsync(20_000))).toBe(10);
                await view.input({ type: "pause" });
                expect(await reads(() => advanceTimersByTimeAsync(20_000))).toBe(0);
            }
        } finally {
            jest.useRealTimers();
        }
        await view.stop();
        expect(await reads(() => view.input({ type: "resume" }))).toBe(0);
        stopCastd("hidden@example.com");
    });

    test("a browser with no display, no castd binary, or a castd that never answers is refused in words, with nothing sent", async () => {
        const sink = sinkOf();
        expect(await startLiveView(noPages(), "headless@example.com", undefined, sink)).toMatchObject({ refusal: expect.stringContaining("without a display") });
        configureCastd(fakeCastd({ binary: () => undefined }).deps);
        expect(await startLiveView(noPages(), "absent@example.com", DISPLAY, sink, { front: noFront })).toBe(NO_CASTD);
        configureCastd(fakeCastd({ startMs: 100 }).deps);
        expect(await startLiveView(noPages(), "silent@example.com", DISPLAY, sink, { front: noFront })).toBe(CASTD_SILENT);
        expect(sink.sent).toEqual([]);
        stopCastd("silent@example.com");
    });

    test("a castd that missed its first start is waited for, and shown once it is up", async () => {
        // Two more budgets hold the restart's own wait (backoff, half a second at first) with room on a busy machine.
        const fake = fakeCastd({ startMs: 1_000 });
        configureCastd(fake.deps);
        const sink = sinkOf();
        const opening = opened(noPages(), "late@example.com", DISPLAY, sink, { front: noFront });
        expect(await pollUntil(() => fake.logs.includes("castd: did not answer in time"), { intervalMs: 10, timeoutMs: 5_000 })).toBe(true);
        answering(fake, GEOMETRY);
        const view = await opening;
        expect(mediaAt(sink, 0).path).toContain("cast-late");
        await view.stop();
        stopCastd("late@example.com");
    });

    test("a viewer that did not ask for a media socket is refused, whatever else it asked", () => {
        expect(refuseWithoutMedia(new URLSearchParams("session=a&media=1"))).toBeUndefined();
        expect(refuseWithoutMedia(new URLSearchParams("session=a"))).toMatchObject({ refusal: expect.stringContaining("Reload the page") });
    });
});
