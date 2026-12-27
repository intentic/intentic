import { parentPort } from "node:worker_threads";
import { serveCalls } from "@intentic/base/worker-calls";
import { arrivedRows, readyToLand, type RowsAsk, snapshotToTravel } from "./conversation-rows.js";

// The conversations' rows made ready off the daemon's loop: thousands of records read, written and packed again take
// seconds on a busy disk, which on the loop would freeze every terminal and stream for as long.

const port = parentPort;
if (port === null) {
    throw new Error("the conversation rows worker requires a parent port");
}

serveCalls<RowsAsk & { readonly id: number }>(port, async (ask) => {
    switch (ask.do) {
        case "snapshot":
            return snapshotToTravel(ask.from, ask.to, new Set(ask.ids));
        case "read":
            return arrivedRows(ask.path);
        case "land":
            return readyToLand(ask.path, ask.landing, ask.homeTitle);
    }
});
