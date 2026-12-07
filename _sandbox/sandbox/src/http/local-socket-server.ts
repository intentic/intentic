import type { ServerOptions } from "node:http";

// node:http arms a 30-second interval for every server that listens (connectionsCheckingInterval), which sweeps for
// requests past headersTimeout or requestTimeout whether or not anything is connected: two wakeups a minute for a server
// nobody calls. A server on an owner-only Unix socket, whose only callers are this daemon's own scripts and the host's
// keeper, needs neither deadline, so both are off and the sweep is set to the longest interval a Node timer takes
// (about 24 days), which an idle daemon never reaches.
const NODE_TIMER_MAX_MS = 2 ** 31 - 1;

export const LOCAL_SOCKET_SERVER: ServerOptions = {
    requestTimeout: 0,
    headersTimeout: 0,
    connectionsCheckingInterval: NODE_TIMER_MAX_MS,
};
