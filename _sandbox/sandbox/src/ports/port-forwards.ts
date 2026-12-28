import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { detectScheme, type PortScheme } from "./port-probe.js";
import type { LoopbackHost } from "./port-scan.js";

// Forward table behind port-<slot>-<sandboxId>.<zone> hostnames: fixed slots mapped to whatever ports the owner
// forwards, so a route stays stable per slot while dev-server ports churn. In-memory only; a restart just re-forwards.
// Slot names are injected here, derived from the connect token.

export interface PortTarget {
    readonly port: number;
    // Loopback address the listener actually dials at; a `localhost` bind can be ::1-only (Vite).
    readonly host: LoopbackHost;
    readonly scheme: PortScheme;
    // The runner whose own loopback port this is (2026-11-23): netd carries the preview down that runner's uplink
    // (PreviewRoute `runner`), and the runner's netd dials `localhost:<port>` there. Absent: a port of this sandbox.
    readonly runner?: string;
}

type Validate = (target: PortTarget, socket: string | undefined) => Promise<boolean>;
interface Assignment extends PortTarget {
    lastUsedAt: number;
    readonly socket?: string | undefined;
    readonly probing?: boolean;
}
export interface PortForwards {
    readonly resolve: (slot: string, validate: Validate) => Promise<PortTarget | undefined>;
    // Maps a port to a slot (its own, else free, else LRU-evicted) and redetects the scheme; returns the slot.
    readonly forward: (port: number, host: LoopbackHost, socket?: string) => Promise<string>;
    readonly unforward: (port: number) => void;
    readonly slotOf: (port: number, socket?: string) => string | undefined;
    // A port on one of this sandbox's runners onto a slot of the same table and grammar (its own, else free, else
    // LRU-evicted), so its address is `port-<slot>-<sandboxId>` like any forward; returns the slot. Nothing is probed:
    // the port is the runner's, and its netd dials it as http.
    readonly forwardRunner: (runner: string, port: number, socket?: string) => string;
    readonly unforwardRunner: (runner: string, port: number) => void;
    readonly slotOfRunner: (runner: string, port: number) => string | undefined;
    // The proxy's resolver; also the LRU touch that keeps live preview traffic's forward warm.
    readonly targetOf: (slot: string) => PortTarget | undefined;
}

export const createPortForwards = (
    slots: readonly string[],
    probe: (port: number, host: LoopbackHost) => Promise<PortScheme | undefined> = detectScheme,
): PortForwards => {
    const assigned = new Map<string, Assignment>();

    // A runner's port and this sandbox's port of the same number are different forwards.
    const slotOfOn = (runner: string | undefined, port: number): string | undefined => {
        for (const [slot, entry] of assigned) {
            if (entry.port === port && entry.runner === runner) {
                return slot;
            }
        }
        return undefined;
    };
    const slotOf = (port: number, socket?: string): string | undefined => {
        const slot = slotOfOn(undefined, port);
        if (slot === undefined || socket === undefined) {
            return slot;
        }
        const entry = assigned.get(slot);
        return entry?.socket === socket && !entry.probing ? slot : undefined;
    };
    const release = (slot: string | undefined): void => {
        if (slot !== undefined) {
            assigned.delete(slot);
            publishRuntimeChange("ports");
        }
    };
    // Its own slot, else a free one, else the least recently used.
    const claim = (own: string | undefined): string =>
        own ??
        slots.find((candidate) => !assigned.has(candidate)) ??
        [...assigned.entries()].toSorted(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt)[0]![0];

    const targetOf = (slot: string): PortTarget | undefined => {
        const entry = assigned.get(slot);
        if (!entry || entry.probing) {
            return undefined;
        }
        entry.lastUsedAt = Date.now();
        return { port: entry.port, host: entry.host, scheme: entry.scheme, ...opt("runner", entry.runner) };
    };
    return {
        targetOf,
        resolve: async (slot, validate) => {
            const entry = assigned.get(slot);
            const target = targetOf(slot);
            if (!entry || !target) {
                return undefined;
            }
            const valid = await validate(target, entry.socket);
            if (assigned.get(slot) !== entry) {
                return undefined;
            }
            if (valid) {
                return target;
            }
            release(slot);
            return undefined;
        },
        forward: async (port, host, socket) => {
            const slot = claim(slotOf(port));
            // Claim before awaiting. Even a re-forward of the same host and port supersedes this probe.
            const pending: Assignment = { port, host, socket, scheme: "http", lastUsedAt: Date.now(), probing: true };
            assigned.set(slot, pending);
            publishRuntimeChange("ports");
            try {
                const scheme = (await probe(port, host)) ?? "http";
                if (assigned.get(slot) !== pending) {
                    throw new Error("Preview slot was reassigned. Forward the port again.");
                }
                assigned.set(slot, { port, host, socket, scheme, lastUsedAt: Date.now() });
                publishRuntimeChange("ports");
                return slot;
            } catch (error) {
                if (assigned.get(slot) === pending) {
                    release(slot);
                }
                throw error;
            }
        },
        unforward: (port) => release(slotOf(port)),
        slotOf,
        forwardRunner: (runner, port, socket) => {
            const slot = claim(slotOfOn(runner, port));
            assigned.set(slot, { port, host: "127.0.0.1", scheme: "http", lastUsedAt: Date.now(), runner, socket });
            publishRuntimeChange("ports");
            return slot;
        },
        unforwardRunner: (runner, port) => release(slotOfOn(runner, port)),
        slotOfRunner: slotOfOn,
    };
};
