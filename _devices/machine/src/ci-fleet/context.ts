import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import type { Log } from "@intentic/local-agent";
import type { CiFleetPass } from "@intentic/sandbox-contract/schemas/ci-fleet";
import type { FleetConfig } from "./config.js";
import { type Discovery, discoverRunners } from "./discover.js";
import { type Holds, readHolds, writeHolds } from "./fleet-holds.js";
import { type FleetStatus, FleetStatusSchema } from "./protocol.js";
import type { FleetSys } from "./sys.js";

/* WHAT EVERY PART OF THE FLEET SERVICE SHARES: its settings, the seam to the computer, its log, the runners as they are
   now, the record of which are down on purpose, and the status the socket answers with. One instance per service
   process (fleet-service.ts); a test builds its own over a temp state folder and a fake computer (ci-fleet-testing.ts). */

// How many lines of one pass are kept: the newest, as a journal keeps them.
const PASS_LINES_KEPT = 200;

const statusPath = (stateDir: string): string => join(stateDir, "status.json");

export interface FleetContext {
    readonly config: FleetConfig;
    readonly sys: FleetSys;
    readonly log: Log;
    // The runners now, with the holds as they stand.
    readonly discover: () => Promise<Discovery>;
    // The holds, changed one change at a time: `change` gets the current record and returns the next.
    readonly holds: {
        readonly read: () => Promise<Holds>;
        readonly change: (change: (holds: Holds) => Holds) => Promise<Holds>;
    };
    readonly status: {
        readonly read: () => FleetStatus;
        // Merges `part` into the status and writes it out, world-readable, for the person's agent.
        readonly update: (part: Partial<FleetStatus>) => Promise<void>;
    };
    // Work the service must not restart under (a unit op, a pass, a registration): the self-update waits for none.
    // `idle` settles once nothing holds the service (at once when nothing does): an update waits on it to restart.
    readonly busy: { readonly hold: () => () => void; readonly count: () => number; readonly idle: () => Promise<void> };
}

// A pass as the status keeps it: its newest lines only.
export const keptPass = (pass: CiFleetPass): CiFleetPass => ({ ...pass, lines: pass.lines.slice(-PASS_LINES_KEPT) });

// One queue for every change of a file, so two changes read and write in turn.
const serialized = (): (<T>(work: () => Promise<T>) => Promise<T>) => {
    let tail: Promise<unknown> = Promise.resolve();
    return async <T>(work: () => Promise<T>): Promise<T> => {
        const turn = tail.then(work, work);
        // the failure reaches the caller through `turn`; the tail only keeps the next change in order
        tail = turn.catch(() => undefined);
        return await turn;
    };
};

// How often heartbeat-only `status.json` changes (where only `slots.at` moved) are persisted to disk; in-memory
// `status.read()` always holds the latest value immediately.
const STATUS_HEARTBEAT_FLUSH_MS = 5 * 60_000;

const statusSignature = (status: FleetStatus): string =>
    JSON.stringify({
        ...status,
        slots: status.slots === undefined ? undefined : { ...status.slots, at: undefined },
    });

export const createFleetContext = async (config: FleetConfig, sys: FleetSys, log: Log, version: string): Promise<FleetContext> => {
    await mkdir(config.stateDir, { recursive: true, mode: 0o755 });
    const kept = await readTextIfExists(statusPath(config.stateDir));
    const before = kept === undefined ? undefined : parseJsonWith(kept, FleetStatusSchema);
    let status: FleetStatus = { ...before, caches: before?.caches ?? [], version, startedAt: new Date(sys.now()).toISOString() };
    let lastWrittenSig: string | undefined;
    let lastWrittenAt = Number.NEGATIVE_INFINITY;
    const inTurn = serialized();
    const statusTurn = serialized();
    let busy = 0;
    // Who waits for the last hold to be released.
    const waiting: (() => void)[] = [];
    // This service is the sole writer of holds.json (fleet-holds.ts); cache in memory so the 3-second drainLook loop
    // does not read and Zod-parse holds.json from disk 28,800 times a day.
    let cachedHolds: Holds | undefined;
    const holds = {
        read: async () => (cachedHolds ??= await readHolds(config.stateDir)),
        change: async (change: (holds: Holds) => Holds) =>
            await inTurn(async () => {
                const current = cachedHolds ?? (await readHolds(config.stateDir));
                const next = change(current);
                await writeHolds(config.stateDir, next);
                cachedHolds = next;
                return next;
            }),
    };
    return {
        config,
        sys,
        log,
        discover: async () => await discoverRunners(sys, await holds.read(), config.janitor.runnersGlob),
        holds,
        status: {
            read: () => status,
            update: async (part) =>
                await statusTurn(async () => {
                    status = { ...status, ...part };
                    const sig = statusSignature(status);
                    const now = sys.now();
                    if (sig === lastWrittenSig && now - lastWrittenAt < STATUS_HEARTBEAT_FLUSH_MS) {
                        return;
                    }
                    await writeFileAtomic(statusPath(config.stateDir), `${JSON.stringify(status, undefined, 2)}\n`, 0o644);
                    lastWrittenSig = sig;
                    lastWrittenAt = now;
                }),
        },
        busy: {
            hold: () => {
                busy += 1;
                let released = false;
                return () => {
                    if (!released) {
                        released = true;
                        busy -= 1;
                        if (busy === 0) {
                            for (const done of waiting.splice(0)) {
                                done();
                            }
                        }
                    }
                };
            },
            count: () => busy,
            idle: async () => {
                if (busy > 0) {
                    await new Promise<void>((done) => waiting.push(done));
                }
            },
        },
    };
};
