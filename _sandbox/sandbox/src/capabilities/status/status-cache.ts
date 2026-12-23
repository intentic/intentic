import { isDeepStrictEqual } from "node:util";
import type { CapabilityStatus } from "@intentic/sandbox-contract/schemas/capabilities";

// A connection's status as its last probe found it, answered at once while the next probe runs behind it: a probe can
// be a network call, a docker exec or a model server's health check, and a list of forty waited on the slowest of them.
// A probe that finds a different answer calls `changed`, which pushes it. An edited connection is probed fresh rather
// than served what its old settings said.
//
// 2026-11-06: the probe behind an answer runs at most once a minute per connection, rather than behind every read. Every
// read probing every connection made a loop of itself: one changed answer pushed `capabilities`, every open window read
// the list again, and that read probed all forty again (GET /capabilities p95 13.5 s, six reads a minute per window).
// A status the contract calls `settling` (a start, a download, a code waiting to be typed) moves on its own and is still
// probed behind every read; any other one moves only by a person or by a change something announces, and such an
// announcement (`moved`) makes every held answer due at once.
//
// 2026-12-23: what a write just did is probed before it is answered (`forget`). Saving a connection again under the same
// settings answered from before the save, so a git token added again to clear "git access needs a re-add" landed under
// that same warning, and corrected itself a moment later.

// The shortest gap between two probes of one connection behind a held answer, counted from when the last one settled.
export const REPROBE_AFTER_MS = 60_000;

export interface StatusCache {
    // The held status, or the first probe's when none is held; the probe behind a held answer runs at most once at a time,
    // and only once it is due.
    readonly status: (id: string, config: unknown, probe: () => Promise<CapabilityStatus>) => Promise<CapabilityStatus>;
    // Drops one connection's held answer, for a change this side just made to it (a save, a new secret, a rename): the next
    // read waits for a probe of it as it is now, and a probe already on its way answers nobody.
    readonly forget: (id: string) => void;
    // Drops every held status whose id is not in `ids`: a removed connection's answer is never asked for again.
    readonly keepOnly: (ids: ReadonlySet<string>) => void;
}

export interface StatusCacheOptions {
    // A probe behind an answer found a different one.
    readonly changed: () => void;
    readonly onProbeError: (error: unknown) => void;
    // A count that moves whenever something outside the probes announces a change that can move a status (a peer
    // connecting or dropping, a sign-in saved). It must not count `changed`'s own announcements, or one changed answer
    // would make every other one due, and two flapping connections would keep each other probing.
    readonly moved?: () => number;
    readonly reprobeAfterMs?: number;
    readonly now?: () => number;
}

interface Held {
    readonly config: string;
    status: CapabilityStatus;
    probing: boolean;
    // When the last probe settled, and the `moved` count it started under.
    checkedAt: number;
    seen: number;
}

export const createStatusCache = ({
    changed,
    onProbeError,
    moved = () => 0,
    reprobeAfterMs = REPROBE_AFTER_MS,
    now = Date.now,
}: StatusCacheOptions): StatusCache => {
    const held = new Map<string, Held>();
    // How often each connection was forgotten, so a first probe that began before one keeps its answer to itself.
    const forgotten = new Map<string, number>();
    const isDue = (entry: Held): boolean =>
        entry.status.settling === true || entry.seen !== moved() || now() - entry.checkedAt >= reprobeAfterMs;
    return {
        status: async (id, config, probe) => {
            const settings = JSON.stringify(config);
            const entry = held.get(id);
            if (entry === undefined || entry.config !== settings) {
                const seen = moved();
                const before = forgotten.get(id);
                const status = await probe();
                if (forgotten.get(id) === before) {
                    held.set(id, { config: settings, status, probing: false, checkedAt: now(), seen });
                }
                return status;
            }
            if (!entry.probing && isDue(entry)) {
                entry.probing = true;
                // Taken as the probe starts: a change announced while it runs may be one it did not see.
                entry.seen = moved();
                void probe().then(
                    (status) => {
                        entry.probing = false;
                        entry.checkedAt = now();
                        const differs = !isDeepStrictEqual(status, entry.status);
                        entry.status = status;
                        // One forgotten meanwhile is no longer what anybody is answered from.
                        if (differs && held.get(id) === entry) {
                            changed();
                        }
                    },
                    (error: unknown) => {
                        entry.probing = false;
                        entry.checkedAt = now();
                        onProbeError(error);
                    },
                );
            }
            return entry.status;
        },
        forget: (id) => {
            held.delete(id);
            forgotten.set(id, (forgotten.get(id) ?? 0) + 1);
        },
        keepOnly: (ids) => {
            for (const id of held.keys()) {
                if (!ids.has(id)) {
                    held.delete(id);
                }
            }
            for (const id of forgotten.keys()) {
                if (!ids.has(id)) {
                    forgotten.delete(id);
                }
            }
        },
    };
};
