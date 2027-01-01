// The process Valgrind counts: `counted-process.js <scenario> setup|full`. Both phases import and build the same things, so their
// instruction counts differ by the scenario's work alone; those phases never print, read the clock or branch on the host.
// `<absolute module> result` is the uncounted --base result check. This same runner supports old revisions, whose own
// counted-process need not know about result comparisons.
import { pathToFileURL } from "node:url";
import type { Scenario } from "./scenario.js";

const [name, phase] = process.argv.slice(2);
if (name === undefined || (phase !== "setup" && phase !== "full" && phase !== "result")) {
    throw new Error("usage: counted-process.js <scenario> setup|full, or <absolute scenario module> result");
}
// Code under test can read the clock itself: code-read's tokenizer stops at a wall-time budget, and Shiki's per-line limit
// checks Date.now in its loop. Under Valgrind that budget can run out partway through a setup, and then the two phases
// start their work from different states, so the difference between them moves with the host's load. A clock that never
// advances keeps every budget unspent.
const FROZEN_EPOCH = Date.UTC(2026, 0, 1);
Object.defineProperty(Date, "now", { value: () => FROZEN_EPOCH });
Object.defineProperty(performance, "now", { value: () => 0 });
const module = phase === "result" ? pathToFileURL(name).href : `./scenarios/${name}.js`;
// SAFETY: counted phases come from scenarios/, and result mode is called only with a module from that same directory.
const { scenario } = (await import(module)) as { scenario: Scenario };
const work = await scenario.setup();
// Setup's I/O lets V8's foreground tasks land wherever wall time puts them; draining them and collecting leaves both
// phases at the same heap and task state when the work starts.
await new Promise((resolve) => setImmediate(resolve));
(globalThis as { gc?: () => void }).gc?.();
// Setup keeps the function reachable; full keeps its result reachable. Only the uncounted result phase prints.
const result = phase === "setup" ? work : await work();
if (phase === "result") {
    const encoded = JSON.stringify(result);
    if (encoded === undefined) {
        throw new Error("a --base comparison needs a JSON-serializable scenario result");
    }
    process.stdout.write(encoded);
} else {
    // SAFETY: this sink exists only to keep the work live through process exit; no other code reads it.
    (globalThis as { perfSink?: unknown }).perfSink = result;
}
