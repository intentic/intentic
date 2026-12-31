import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "pino";
import { startLoopWatchdog } from "./loop-watchdog.js";

/* Run as a program by loop-witness.integration.test.ts, on Node, whose inspector the suites' own runtime lacks: stands its loop
   still in the way argv[2] names and prints what the watchdog says of it, a JSON line per warning. argv[3] is what `file`
   reads, and argv[4] the log a stall that long is written to. */

function countsInJavaScript(): number {
    const until = performance.now() + 3_000;
    let sum = 0;
    while (performance.now() < until) {
        sum += Math.sqrt(sum + 1);
    }
    return sum;
}

const lengthOf = (line: string): number => line.length;

function readsAFileThatWaits(path: string): number[] {
    return readFileSync(path, "utf8").split("\n").map(lengthOf);
}

if (import.meta.main) {
    const [, , way, path = "", log] = process.argv;
    const line = (about: unknown, words: string): void => console.log(JSON.stringify({ ...(about as object), words }));
    const watchdog = startLoopWatchdog({ warn: line, info: line, error: line } as unknown as Logger, log);
    // Past the first tick, which starts the thread, and a few healthy ones.
    await sleep(1_500);
    console.log(JSON.stringify({ words: "standing still" }));
    if (way === "javascript") {
        countsInJavaScript();
    } else {
        readsAFileThatWaits(path);
    }
    await sleep(800);
    watchdog.stop();
}
