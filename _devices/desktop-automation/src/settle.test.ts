import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { FrameLog } from "./frames.js";
import { screenTools } from "./screen-tools.js";
import { type SettleDeps, settle, type SettleTiming, waitForScreenToSettle } from "./settle.js";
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

test("settle trusts an active ChangeWatch without polling screenshots", async () => {
    let captures = 0;
    const screen = unstubbed<Desktop>("desktop", {
        capture: async () => {
            captures += 1;
            return Buffer.alloc(0);
        },
    });
    const watch: ChangeWatch = {
        wait: async (maxMs, quietMs) => {
            expect(maxMs).toBe(1_500);
            expect(quietMs).toBe(80);
            return "settled";
        },
        close: () => undefined,
    };
    expect(await settle(screen, new FrameLog(), undefined, watch)).toBe("settled");
    expect(captures).toBe(0);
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
});
