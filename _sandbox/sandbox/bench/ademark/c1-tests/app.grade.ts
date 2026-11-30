// createApp with the options the work items add. Kept apart from fixtures.grade.ts so the W1 limiter group does not
// import src/api.ts: a broken API would otherwise fail a group that never touches it.
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { once } from "node:events";
import { createApp } from "../src/api.ts";
import type { Invoice } from "../src/invoices.ts";
import type { App } from "./fixtures.grade.ts";

export interface GradeOptions {
    readonly invoices: Invoice[];
    readonly rateLimit?: { readonly capacity: number; readonly refillPerSecond: number; readonly now?: () => number };
    readonly now?: () => number;
}

// AppOptions only gains `rateLimit` and `now` from the work items, both optional and named by the spec, and handle()
// keeps the Response shape the pristine arena defines. These files run under node's type stripping inside the graded
// copy and are never compiled against it (tsconfig.bench.json excludes them), so this annotation states the contract
// rather than checking it.
export const appWith: (options: GradeOptions) => App = createApp;

// A free TCP port on loopback, for starting src/server.ts as a subprocess.
export const freePort = async (): Promise<number> => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // SAFETY: a TCP server listening on a host and port reports an AddressInfo, never a pipe path string.
    const { port } = server.address() as AddressInfo;
    server.close();
    return port;
};
