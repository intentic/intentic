import { parentPort } from "node:worker_threads";
import { serveCalls } from "@intentic/base/worker-calls";
import { type ChromiumHistoryAsk, readChromiumHistoryCopy } from "./chromium-history.js";

// Reads a copied Chromium History SQLite database off the daemon's event loop: replaying a large WAL and scanning
// hundreds of thousands of rows would otherwise freeze every terminal and stream on a busy disk.

const port = parentPort;
if (port === null) {
    throw new Error("the chromium history worker requires a parent port");
}

serveCalls<ChromiumHistoryAsk & { readonly id: number }>(port, async (ask) => readChromiumHistoryCopy(ask.path));
