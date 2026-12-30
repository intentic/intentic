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

// What a forward was given for: the listening socket, and what its server is known by over a restart (port-vet.ts marksOf).
export interface Listener {
    readonly socket?: string | undefined;
    readonly marks?: readonly string[] | undefined;
}

// What a forward's port has on it now: a listener that may be forwarded, nothing at all (or a runner that is away, which
// cannot say), or one that may not be.
export type Seen = (Listener & { readonly host: LoopbackHost }) | "absent" | "refused";

type Look = (target: PortTarget) => Promise<Seen>;
interface Assignment {
    readonly port: number;
    host: LoopbackHost;
    scheme: PortScheme;
    readonly runner?: string;
    socket?: string | undefined;
    marks?: readonly string[] | undefined;
    lastUsedAt: number;
    // Its first probe is still out, so there is nothing to serve yet.
    probing: boolean;
    // The probe a second ask for the same listener joins.
    probe?: Promise<string> | undefined;
}

/* A FORWARD OUTLIVES ITS SERVER'S RESTART, NEVER ITS SERVER (2026-12-30). The address is public, so whatever else takes the
   port must not be served at it. A dev server restarts all day, though, on a config change or a new dependency, and an
   address that died with each run would have to be handed out again every time. So the same server back on the port keeps
   the slot, another one there ends it, and a port with nothing on it is held for the next run. */
const sameServer = (held: Listener, seen: Listener): boolean => held.socket === seen.socket || held.marks?.some((mark) => seen.marks?.includes(mark)) === true;

export interface PortForwards {
    // The proxy's resolver, over a fresh look at what the port has on it.
    readonly resolve: (slot: string, look: Look) => Promise<PortTarget | undefined>;
    // Maps a port to a slot (its own, else free, else LRU-evicted) and redetects the scheme; returns the slot.
    readonly forward: (port: number, host: LoopbackHost, listener?: Listener) => Promise<string>;
    readonly unforward: (port: number) => void;
    // The slot serving the port; given a listener, only while it is the one the forward was given for.
    readonly slotOf: (port: number, listener?: Listener) => string | undefined;
    // A port on one of this sandbox's runners onto a slot of the same table and grammar (its own, else free, else
    // LRU-evicted), so its address is `port-<slot>-<sandboxId>` like any forward; returns the slot. Nothing is probed:
    // the port is the runner's, and its netd dials it as http.
    readonly forwardRunner: (runner: string, port: number, listener?: Listener) => string;
    readonly unforwardRunner: (runner: string, port: number) => void;
    readonly slotOfRunner: (runner: string, port: number) => string | undefined;
    // Also the LRU touch that keeps live preview traffic's forward warm.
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
    const slotOf = (port: number, listener?: Listener): string | undefined => {
        const slot = slotOfOn(undefined, port);
        const entry = slot === undefined ? undefined : assigned.get(slot);
        return listener === undefined || (entry !== undefined && !entry.probing && sameServer(entry, listener)) ? slot : undefined;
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
    // The slot's own entry when it is for this listener already, taking its newer socket: whoever is viewing it goes on
    // being served. Otherwise a new entry in its place.
    const assign = (slot: string, runner: string | undefined, port: number, host: LoopbackHost, { socket, marks }: Listener): Assignment => {
        const held = assigned.get(slot);
        const kept = held !== undefined && held.port === port && held.runner === runner && held.host === host && sameServer(held, { socket, marks });
        const lastUsedAt = Date.now();
        const entry: Assignment = kept ? held : { port, host, scheme: "http", ...opt("runner", runner), lastUsedAt, probing: runner === undefined };
        Object.assign(entry, { socket, marks, lastUsedAt });
        assigned.set(slot, entry);
        publishRuntimeChange("ports");
        return entry;
    };
    const probed = async (slot: string, entry: Assignment): Promise<string> => {
        try {
            const scheme = (await probe(entry.port, entry.host)) ?? "http";
            if (assigned.get(slot) !== entry) {
                throw new Error("Preview slot was reassigned. Forward the port again.");
            }
            Object.assign(entry, { scheme, probing: false });
            publishRuntimeChange("ports");
            return slot;
        } catch (error) {
            if (assigned.get(slot) === entry) {
                release(slot);
            }
            throw error;
        } finally {
            entry.probe = undefined;
        }
    };
    return {
        targetOf,
        resolve: async (slot, look) => {
            const entry = assigned.get(slot);
            const target = targetOf(slot);
            if (!entry || !target) {
                return undefined;
            }
            const seen = await look(target);
            if (assigned.get(slot) !== entry) {
                return undefined;
            }
            if (seen === "absent") {
                // Dialled anyway, so the page says that nothing answers rather than that nothing was forwarded.
                return target;
            }
            if (seen === "refused" || !sameServer(entry, seen)) {
                release(slot);
                return undefined;
            }
            if (entry.socket !== seen.socket) {
                Object.assign(entry, seen);
                publishRuntimeChange("ports");
            }
            return targetOf(slot);
        },
        forward: (port, host, listener = {}) => {
            const slot = claim(slotOf(port));
            // Claimed before anything is awaited, so a later forward of another listener supersedes this one's probe.
            const entry = assign(slot, undefined, port, host, listener);
            entry.probe ??= probed(slot, entry);
            return entry.probe;
        },
        unforward: (port) => release(slotOf(port)),
        slotOf,
        forwardRunner: (runner, port, listener = {}) => {
            const slot = claim(slotOfOn(runner, port));
            assign(slot, runner, port, "127.0.0.1", listener);
            return slot;
        },
        unforwardRunner: (runner, port) => release(slotOfOn(runner, port)),
        slotOfRunner: slotOfOn,
    };
};
