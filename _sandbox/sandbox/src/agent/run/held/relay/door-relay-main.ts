import { createConnection } from "node:net";
import type { AddressInfo } from "node:net";
import { startPeriodic } from "@intentic/base/async";
import { createDoorRelay } from "./door-relay-server.js";

// The program of door-relay-server.ts, started by path for one held agent (door-relay.ts): `<this> <the daemon's address>`.
// It says `ready <port>` once it answers there, and is ended with the agent.

// A daemon that is not there for this long is not coming, and neither is anybody to end this program.
const NOBODY_CAME_MS = 15 * 60_000;
const LOOK_MS = 60_000;

const daemon = process.argv[2] ?? "";
const { hostname, port } = new URL(daemon);

const server = createDoorRelay(daemon);
server.listen(0, "127.0.0.1", () => {
    // SAFETY: a server listening on a host and a port has an AddressInfo.
    process.stdout.write(`ready ${String((server.address() as AddressInfo).port)}\n`);
});
// Whoever started it reads that line and no more, and may be gone before it is said.
process.stdout.on("error", () => undefined);

const daemonThere = (): Promise<boolean> =>
    new Promise((resolve) => {
        const look = createConnection({ host: hostname, port: Number(port) });
        look.once("connect", () => {
            look.destroy();
            resolve(true);
        });
        look.once("error", () => resolve(false));
    });

let seen = Date.now();
startPeriodic({
    warmupMs: LOOK_MS,
    everyMs: LOOK_MS,
    run: async () => {
        if (await daemonThere()) {
            seen = Date.now();
        } else if (Date.now() - seen > NOBODY_CAME_MS) {
            process.exit(0);
        }
    },
});
