// Preloaded into the daemon (slow-disk.ts): writes down every pause of its main loop past NOTED_MS, as `<when it ended> <ms>`.
// A 5 ms timer rather than the daemon's own figures, which are the maximum of a minute (resource-metrics.jsonl) or start
// at 1.5 s (loop-watchdog.ts). Every child inherits NODE_OPTIONS, so the daemon's copy is taken away before it starts any.
const { appendFileSync } = require("node:fs");

const TICK_MS = 5;
const NOTED_MS = 20;

if (process.argv[1]?.endsWith("/opt/sandbox/dist/main.js")) {
    delete process.env.NODE_OPTIONS;
    let last = process.hrtime.bigint();
    setInterval(() => {
        const now = process.hrtime.bigint();
        const pause = Number(now - last) / 1e6 - TICK_MS;
        last = now;
        if (pause >= NOTED_MS) {
            appendFileSync("/faults/pauses", `${Date.now()} ${pause.toFixed(0)}\n`);
        }
    }, TICK_MS).unref();
}
