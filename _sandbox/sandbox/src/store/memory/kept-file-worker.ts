import { parentPort, workerData } from "node:worker_threads";
import { serveCalls } from "@intentic/base/worker-calls";
import { keptFile, readImage, writeCopy } from "./kept-file.js";
import type { StoreAsk, StoreThread } from "./memory-database.js";

// The store thread: the one place that waits for the disk on behalf of a database held in memory (memory-database.ts).

const port = parentPort;
if (port === null) {
    throw new Error("the store thread requires a parent port");
}

const { path, ended } = workerData as StoreThread;
const gone = new Int32Array(ended);
const file = keptFile(path, () => Atomics.load(gone, 0) === 1);

const answer = (ask: StoreAsk): unknown => {
    switch (ask.do) {
        case "write":
            return file.write(ask.changes);
        case "level":
            return file.level(ask.image, ask.aside);
        case "copy":
            return writeCopy(ask.image, ask.to);
        case "read":
            return readImage(ask.from);
    }
};

serveCalls<StoreAsk & { readonly id: number }>(port, async (ask) => answer(ask));
