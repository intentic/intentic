import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { FrameLog, shoot } from "./frames.js";
import { crop, decodePng } from "./png.js";
import { screenTools } from "./screen-tools.js";
import { pictureOnceSettled, type SettleDeps, type SettleTiming, waitForScreenToSettle, waitUntil } from "./settle.js";
import type { ChangeWatch, Desktop } from "./types.js";
import { ElementRefs } from "./view.js";

/* The confirming screenshot waits for the screen to change and then hold still, instead of a fixed beat that was too
   long for a redraw that lands at once and too short for an app that reacts late (2026-10-20). Reads are digests from a
   hand-written sequence; time is a hand-driven clock, each read costing `readMs`. */

const TIMING: SettleTiming = { maxMs: 1_500, quietMs: 80, pollMs: 50 };

const run = async (digests: readonly string[], baseline: string | undefined, readMs = 10, timing = TIMING) => {
    let at = 0;
    let reads = 0;
    const deps: SettleDeps = { now: () => at, sleep: async (ms) => void (at += ms) };
    const read = async (): Promise<string> => {
        at += readMs;
        const digest = digests[Math.min(reads, digests.length - 1)] ?? "";
        reads += 1;
        return digest;
    };
    const outcome = await waitForScreenToSettle(read, baseline, timing, deps);
    return { outcome, elapsed: at, reads };
};

test("a screen that changes and holds still ends the wait early", async () => {
    const result = await run(["before", "menu", "menu", "menu", "menu"], "before");
    expect(result.outcome).toBe("settled");
    expect(result.elapsed).toBeLessThan(400);
});

test("an app that reacts after the old 400 ms beat is still waited for, not called unchanged", async () => {
    // 10 reads of the old frame (600 ms at 60 ms a look), then the change.
    const digests = [...Array.from({ length: 10 }, () => "before"), "dialog", "dialog", "dialog", "dialog"];
    const result = await run(digests, "before");
    expect(result.outcome).toBe("settled");
    expect(result.elapsed).toBeGreaterThan(400);
    expect(result.elapsed).toBeLessThanOrEqual(TIMING.maxMs);
});

test("a screen that never holds still (a video) is cut off at the cap", async () => {
    const result = await run(
        Array.from({ length: 200 }, (_, index) => `frame-${index}`),
        "before",
    );
    expect(result.outcome).toBe("moving");
    expect(result.elapsed).toBeLessThanOrEqual(TIMING.maxMs);
});

test("a slow read (adb) with no quiet window: two equal reads in a row, and no read started past the cap", async () => {
    const phone: SettleTiming = { maxMs: 700, quietMs: 0, pollMs: 0 };
    const settled = await run(["before", "app", "app"], "before", 200, phone);
    expect(settled).toEqual({ outcome: "settled", elapsed: 600, reads: 3 });
    const capped = await run(["before"], "before", 200, phone);
    // Three reads fit; a fourth would end at 800, past the cap, so it is not started.
    expect(capped).toEqual({ outcome: "unchanged", elapsed: 600, reads: 3 });
});

test("nothing new ends the wait sooner than a change does, and one that goes on moving is given its own time", async () => {
    const timing: SettleTiming = { ...TIMING, noneMs: 700, movingMs: 300 };
    const nothing = await run(["before"], "before", 10, timing);
    expect([nothing.outcome, nothing.elapsed <= 700]).toEqual(["unchanged", true]);
    // The video starts late: its 300 ms are counted from there.
    const late = await run([...Array.from({ length: 10 }, () => "before"), ...Array.from({ length: 99 }, (_, index) => `frame-${index}`)], "before", 10, timing);
    expect(late.outcome).toBe("moving");
    expect(late.elapsed).toBeGreaterThan(800);
    expect(late.elapsed).toBeLessThanOrEqual(970);
});

// A desktop that says itself when something is drawn: what each wait on it answers, and the shade it shows after that.
type Turn = readonly [Awaited<ReturnType<ChangeWatch["wait"]>>, number];
const saying = (...turns: readonly Turn[]) => {
    let shade = 1;
    let pictures = 0;
    const waits: number[] = [];
    const capturePixels = async () => {
        pictures += 1;
        return { width: 10, height: 10, data: new Uint8Array(10 * 10 * 3).fill(shade) };
    };
    const screen = unstubbed<Desktop>("desktop", { capturePixels });
    const watch: ChangeWatch = {
        wait: async ({ noneMs, quietMs, movingMs }) => {
            expect([80, 700]).toContain(quietMs);
            expect(movingMs).toBeLessThanOrEqual(2_000);
            const [outcome, after] = turns[waits.length] ?? ["unchanged", shade];
            waits.push(noneMs);
            shade = after;
            return outcome;
        },
        close: () => undefined,
    };
    return { screen, capturePixels, watch, waits, pictures: () => pictures };
};

test("the screen's own word ends the wait with one picture, and what was drawn without changing a pixel does not", async () => {
    const shown = async ({ screen, watch }: ReturnType<typeof saying>) => {
        const log = new FrameLog();
        await shoot(screen, log);
        return (await pictureOnceSettled(screen, log, undefined, watch))?.shown.data[0];
    };
    const plain = saying(["settled", 2]);
    expect([await shown(plain), plain.pictures(), plain.waits]).toEqual([2, 2, [700]]);
    // The pointer's shape changed first (the same picture), and the menu opened after it.
    const late = saying(["settled", 1], ["settled", 2]);
    expect([await shown(late), late.waits]).toEqual([2, [700, 700]]);
    const nothing = saying(["settled", 1], ["unchanged", 1]);
    expect([await shown(nothing), nothing.waits.length]).toEqual([1, 2]);
    // A watch that broke says nothing, and the caller looks for itself.
    expect(await shown(saying([undefined, 2]))).toBeUndefined();
});

test("screenTools arms watchChanges before the action, waits on it, and closes it even on error", async () => {
    const order: string[] = [];
    const pixels = { width: 10, height: 10, data: new Uint8Array(10 * 10 * 3).fill(42) };
    const screen = unstubbed<Desktop>("desktop", {
        frame: async () => ({ width: 10, height: 10, origin: { x: 0, y: 0 } }),
        capturePixels: async () => pixels,
        watchChanges: async () => {
            order.push("watch:arm");
            return {
                wait: async () => {
                    order.push("watch:wait");
                    return "unchanged";
                },
                close: () => void order.push("watch:close"),
            };
        },
        click: async () => void order.push("click"),
    });
    const frames = new FrameLog();
    const tools = screenTools(
        { open: async () => ({ screen }), frames, refs: new ElementRefs(), pointerTool: "input", place: "desktop", displays: false, readsClipboard: true },
        { drive: () => undefined },
    );
    await tools.screenshot.run({}, undefined);
    const unchanged = await tools.pointer.run({ action: "left_click", coordinate: [5, 5] }, undefined);
    expect(order).toEqual(["watch:arm", "click", "watch:wait", "watch:close"]);
    const parts = z.object({ content: z.array(z.object({ type: z.string() })) }).parse(unchanged).content;
    // Unchanged confirming look answers in text only, skipping PNG encoding.
    expect(parts.map((part) => part.type)).toEqual(["text"]);
    // A wait has done nothing the screen could still be answering, so it only looks.
    await tools.pointer.run({ action: "wait", ms: 1 }, undefined);
    expect(order).toHaveLength(4);
});

test("screenTools without watchChanges reuses the settled capture instead of re-capturing after settle", async () => {
    let shade = 10;
    let captures = 0;
    let frameReads = 0;
    const screen = unstubbed<Desktop>("desktop", {
        frame: async () => {
            frameReads += 1;
            return { width: 10, height: 10, origin: { x: 0, y: 0 } };
        },
        capturePixels: async () => {
            captures += 1;
            return { width: 10, height: 10, data: new Uint8Array(10 * 10 * 3).fill(shade) };
        },
        click: async () => {
            shade = 99;
        },
    });
    const frames = new FrameLog();
    const tools = screenTools(
        { open: async () => ({ screen }), frames, refs: new ElementRefs(), pointerTool: "input", place: "desktop", displays: false, readsClipboard: true },
        { drive: () => undefined },
    );
    await tools.screenshot.run({}, undefined);
    captures = 0;
    frameReads = 0;
    const answer = await tools.pointer.run({ action: "left_click", coordinate: [5, 5] }, undefined);
    const parts = z.object({ content: z.array(z.object({ type: z.string() })) }).parse(answer).content;
    expect(parts.map((part) => part.type)).toEqual(["text", "text", "image"]);
    // Settle needed 3 reads (change + 80ms quiet at 50ms poll) and confirmingLook reused the last one without an extra capture.
    expect(captures).toBeLessThanOrEqual(4);
    // reshootRegion consulted frame() at most once (not once for settle and again for reshoot).
    expect(frameReads).toBe(1);
});

// The same, for what arms its watch itself and looks at the screen between two waits.
const desktopSaying = (...turns: readonly Turn[]) => {
    const { capturePixels, watch, waits } = saying(...turns);
    return { screen: unstubbed<Desktop>("desktop", { capturePixels, watchChanges: async () => watch }), waits };
};

test("waiting for a change ends with it, and one from before the wait began counts", async () => {
    const before = async ({ screen }: ReturnType<typeof desktopSaying>) => (await shoot(screen, new FrameLog())).frame.digest;
    const asked = { until: "change", maxMs: 5_000 } as const;
    // Something was drawn that changed no pixel, and then what was waited for.
    const late = desktopSaying(["settled", 1], ["settled", 2]);
    expect(await waitUntil(late.screen, undefined, { ...asked, before: await before(late) })).toBe(true);
    expect(late.waits).toHaveLength(2);
    const sooner = desktopSaying();
    expect(await waitUntil(sooner.screen, undefined, { ...asked, before: "what it showed" })).toBe(true);
    expect(sooner.waits).toEqual([]);
    const never = desktopSaying();
    expect(await waitUntil(never.screen, undefined, { ...asked, maxMs: 0, before: await before(never) })).toBe(false);
});

test("waiting for a still screen goes on for as long as something is drawn", async () => {
    const busy = desktopSaying(["moving", 2], ["moving", 3], ["unchanged", 3]);
    expect(await waitUntil(busy.screen, undefined, { until: "still", maxMs: 5_000, before: undefined })).toBe(true);
    expect(busy.waits).toEqual([700, 700, 700]);
    const film = desktopSaying(["moving", 2]);
    expect(await waitUntil(film.screen, undefined, { until: "still", maxMs: 0, before: undefined })).toBe(false);
});

test("a screen that says nothing of what is drawn is looked at until it changes", async () => {
    let looks = 0;
    const screen = unstubbed<Desktop>("desktop", {
        capturePixels: async () => ({ width: 10, height: 10, data: new Uint8Array(300).fill(++looks > 4 ? 9 : 1) }),
    });
    expect(await waitUntil(screen, undefined, { until: "change", maxMs: 5_000, before: undefined })).toBe(true);
    expect(looks).toBeLessThan(10);
});

// A desktop of 1000×600 whose button lights a patch of it, and its tools.
const lit = (at: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }, scale = 1) => {
    const [width, height] = [1000 * scale, 600 * scale];
    const data = new Uint8Array(width * height * 3).fill(40);
    const points: unknown[] = [];
    const screen = unstubbed<Desktop>("desktop", {
        frame: async () => ({ width, height, origin: { x: 0, y: 0 } }),
        capturePixels: async (region) => {
            const part = region ?? { x: 0, y: 0, width, height };
            return crop({ width, height, data: new Uint8Array(data) }, part);
        },
        click: async (to) => {
            points.push(to);
            for (let y = at.y * scale; y < (at.y + at.height) * scale; y++) {
                data.fill(200 + points.length, (y * width + at.x * scale) * 3, (y * width + (at.x + at.width) * scale) * 3);
            }
        },
    });
    const tools = screenTools(
        { open: async () => ({ screen }), frames: new FrameLog(), refs: new ElementRefs(), pointerTool: "input", place: "desktop", displays: false, readsClipboard: true },
        { drive: () => undefined },
    );
    const answerOf = async (input: unknown) => {
        const { content } = z
            .object({ content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional() })) })
            .parse(await tools.pointer.run(tools.pointer.input.parse(input), undefined));
        const image = content.find(({ type }) => type === "image")?.data;
        const size = image === undefined ? undefined : decodePng(Buffer.from(image, "base64"));
        return { text: content.map(({ text }) => text ?? "").join("\n"), size: size === undefined ? undefined : [size.width, size.height] };
    };
    return { tools, points, answerOf };
};

const idsIn = (text: string): string[] => [...new Set(text.match(/[0-9a-f]{4}-\d+/g))];

test("a press that changes a small part is answered with that part, and each place is read in the picture it was seen in", async () => {
    const { tools, points, answerOf } = lit({ x: 500, y: 300, width: 100, height: 40 });
    await tools.screenshot.run({}, undefined);
    const pressed = await answerOf({ action: "left_click", coordinate: [5, 5] });
    expect(pressed.size).toEqual([240, 120]);
    expect(pressed.text).toContain("Only the part at (430, 260), 240×120, of screenshot");
    const [whole = "", part = ""] = idsIn(pressed.text);
    // Read off neither by name, and it could be either.
    await expect(answerOf({ action: "left_click", coordinate: [10, 10] })).rejects.toThrow(/Two screenshots are current/);
    // Where it changed, the whole one no longer says what is there.
    await expect(answerOf({ action: "left_click", coordinate: [550, 320], frame: whole })).rejects.toThrow(new RegExp(`has changed since. Read it off screenshot ${part}`));
    await answerOf({ action: "left_click", coordinate: [10, 10], frame: part });
    expect(points.at(-1)).toEqual({ x: 440, y: 270 });
});

test("beside the part that changed the whole picture still holds, with its id or where nothing else could be meant", async () => {
    const { tools, points, answerOf } = lit({ x: 500, y: 300, width: 100, height: 40 });
    await tools.screenshot.run({}, undefined);
    const [whole = ""] = idsIn((await answerOf({ action: "left_click", coordinate: [5, 5] })).text);
    await answerOf({ action: "left_click", coordinate: [20, 30], frame: whole });
    await answerOf({ action: "left_click", coordinate: [900, 500] });
    expect(points.slice(1)).toEqual([
        { x: 20, y: 30 },
        { x: 900, y: 500 },
    ]);
});

test("a part of a screen that was shrunk is shown at its own size, and a change of most of it whole", async () => {
    const large = lit({ x: 500, y: 300, width: 100, height: 40 }, 3);
    await large.tools.screenshot.run({}, undefined);
    const [width = 0] = (await large.answerOf({ action: "left_click", coordinate: [5, 5] })).size ?? [];
    // The 300 pixels that changed with what is around them, off a screen of 3000 shown as 1385.
    expect(width).toBeGreaterThanOrEqual(332);
    expect(width).toBeLessThan(400);
    const most = lit({ x: 0, y: 0, width: 900, height: 500 });
    await most.tools.screenshot.run({}, undefined);
    expect((await most.answerOf({ action: "left_click", coordinate: [5, 5] })).size).toEqual([1000, 600]);
});

test("a wait says whether the screen changed, and shows it", async () => {
    const { tools, answerOf } = lit({ x: 500, y: 300, width: 100, height: 40 });
    await tools.screenshot.run({}, undefined);
    const nothing = await answerOf({ action: "wait", until: "change", ms: 300 });
    expect(nothing.text).toMatch(/^Nothing changed within 0\.\d s\./);
    const pressing = answerOf({ action: "wait", until: "change", region: [480, 280, 200, 100] });
    // allow(timing-hazards): the wait has nothing to say until the change, and has to be well under way when it comes
    await new Promise((resolve) => setTimeout(resolve, 250));
    await answerOf({ action: "left_click", coordinate: [5, 5] });
    expect((await pressing).text).toMatch(/^The screen changed/);
});
