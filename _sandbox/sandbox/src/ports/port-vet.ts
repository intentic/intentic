import type { Config } from "../env.config.js";
import { isDevToolsPort } from "./port-identity.js";
import { preferredListeners, type ListeningPort } from "./port-scan.js";

/* Whether a port may be given an address on the outside, read off a fresh scan: the same reasons for this sandbox's own
   forward (ports.routes.ts) and for a runner's port the parent asks this runner about (runners/live, 2026-11-23). */

// The daemon's own listeners, never listed or forwarded: netd's daemon port, its preview port and its loopback listener
// (bootstrap/netd-door.ts listenConfigOf), and sshd. The loopback one binds every interface in a container and answers the
// daemon's whole API, which on a runner (no auth) a preview of it would hand to anyone with the address (2026-11-23).
export const daemonListenerPorts = (config: { readonly [K in "sandbox" | "preview" | "local"]: Pick<Config[K], "port"> }): ReadonlySet<number> =>
    new Set([config.sandbox.port, config.preview.port, config.local.port, 22]);

export interface PortVerdict {
    readonly refused?: string;
    readonly socket?: string;
}

type Endpoint = { refused: string; socket?: never } | { refused?: never; socket: string; host: ListeningPort["host"] };

// The proxy dials one family explicitly. A runner dials localhost, so both families must agree.
export const vetEndpoint = (
    port: number,
    listeners: readonly ListeningPort[],
    reserved: ReadonlySet<number>,
    tunnels: ReadonlySet<number>,
    dial: "local" | "runner" = "local",
): Endpoint => {
    if (tunnels.has(port)) {
        return { refused: "A tunnel to a device cannot be forwarded" };
    }
    if (reserved.has(port)) {
        return { refused: `port ${port} belongs to the sandbox itself and can't be forwarded` };
    }
    const candidates = listeners.filter((row) => row.port === port);
    const [selected] = preferredListeners(candidates);
    if (!selected) {
        return { refused: `nothing is listening on port ${port}` };
    }
    if (!selected.forwardable) {
        return { refused: `port ${port} is bound to a loopback address the preview proxy can't reach` };
    }
    const reachable = candidates.filter((row) => row.forwardable && (dial === "runner" || row.host === selected.host));
    if (reachable.some(isDevToolsPort)) {
        return { refused: `port ${port} drives a browser through DevTools and exposes signed-in sessions. It cannot be forwarded.` };
    }
    if (reachable.length > 1 && (selected.pid === undefined || reachable.some((row) => row.pid !== selected.pid))) {
        return { refused: "Conflicting listeners share this port." };
    }
    if (reachable.some((row) => !row.socket)) {
        return { refused: "The listening socket could not be identified." };
    }
    // A localhost dial can land on either family. Replacing either socket retires the forward.
    return { socket: reachable.map((row) => row.socket).sort().join(","), host: selected.host };
};

// Automatic routes may only use an endpoint with one identifiable destination. Manual forwarding
// reports a reason instead, so the owner can see which listener needs attention.
export const unambiguousListeners = (listeners: readonly ListeningPort[]): ListeningPort[] => {
    const groups = Map.groupBy(
        listeners.filter((row) => row.forwardable),
        (row) => `${row.host}:${row.port}`,
    );
    return [...groups.values()].flatMap((rows) => (rows.length === 1 && !rows.some(isDevToolsPort) ? rows : []));
};
