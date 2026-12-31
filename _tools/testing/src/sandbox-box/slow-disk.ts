import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Box, type BoxOptions } from "./box.js";
import { dockerWithInput, labelOf } from "./docker.js";
import type { Flooded } from "./hand.js";

// A sandbox whose disk takes 300 ms longer over every sync, and a meter on its daemon's main loop. The disk is healthy
// while the sandbox boots, so what is measured is the daemon at work and not its start.

export const SLOW_SYNC_MS = 300;

const source = (name: string): string => readFileSync(join(import.meta.dirname, name), "utf8");

// Built with the image's own compiler, against the C library it will be loaded into.
const builtLibrary = (image: string, run: string): Promise<Buffer> =>
    dockerWithInput(
        [
            "run",
            "-i",
            "--rm",
            "--label",
            labelOf(run),
            "--entrypoint",
            "sh",
            image,
            "-c",
            "gcc -shared -fPIC -O2 -x c -o /tmp/slow.so - -ldl && cat /tmp/slow.so",
        ],
        source("slow-sync.c"),
    );

export const slowDiskBox = async (options: BoxOptions): Promise<Box> =>
    Box.ready({
        ...options,
        env: {
            ...options.env,
            LD_PRELOAD: "/faults/slow-sync.so",
            SLOW_SYNC_MS: String(SLOW_SYNC_MS),
            NODE_OPTIONS: "--require=/faults/loop-meter.cjs",
        },
        files: [
            ...(options.files ?? []),
            { to: "/faults/slow-sync.so", content: await builtLibrary(options.image, options.run) },
            { to: "/faults/loop-meter.cjs", content: source("loop-meter.cjs") },
        ],
    });

const CONVERSATION = "slow-disk";
// Eight writers for this long: some thousands of writes, so SQLite folds its log into the database (every 1,000 pages) a
// few times over, which is when it syncs.
const WRITES = { count: 6_000, parallel: 8, forMs: 20_000 };
const SETTLE_MS = 3_000;

export interface SlowDiskReading {
    /** The daemon's longest main-loop pause while it wrote, in ms. */
    readonly worstPauseMs: number;
    /** Pauses past 100 ms. */
    readonly longPauses: number;
    readonly writes: Flooded;
}

/** Writes state through the daemon's own routes with every sync slowed, and reads what that did to its loop. */
export const underSlowSyncs = async (box: Box): Promise<SlowDiskReading> => {
    const { hand } = box;
    // A turn nobody can answer (no provider is connected) still opens the conversation the writes below are made to.
    await hand.json({ method: "POST", path: "/agent", body: { prompt: "hello", conversationId: CONVERSATION } });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await hand.write("/faults/slow", "");
    const from = await hand.now();
    const writes = await hand.flood({
        path: `/agents/${CONVERSATION}/rename`,
        body: { title: "renamed for the {n}th time, to write one row" },
        ...WRITES,
    });
    const until = await hand.now();
    if (writes.refused > 0 || writes.sent < WRITES.parallel) {
        throw new Error(
            `${String(writes.refused)} of ${String(writes.sent)} writes were refused, so nothing was measured: ${writes.why ?? "no reason given"}`,
        );
    }
    // Pauses still open when the last write was answered are noted once they end.
    await new Promise((resolve) => setTimeout(resolve, 2 * SLOW_SYNC_MS));
    if ((await box.exec("tr '\\0' '\\n' < /proc/$(pgrep -f '^node .*sandbox/dist/main.js')/environ | grep -c slow-sync.so")).trim() !== "1") {
        throw new Error("the daemon did not load the slow disk's library, so its syncs were never slowed");
    }
    const pauses = ((await hand.read("/faults/pauses")) ?? "")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.split(" ").map(Number))
        .filter(([at = 0]) => at >= from && at <= until + 2 * SLOW_SYNC_MS)
        .map(([, ms = 0]) => ms);
    return { worstPauseMs: Math.max(0, ...pauses), longPauses: pauses.filter((ms) => ms > 100).length, writes };
};
