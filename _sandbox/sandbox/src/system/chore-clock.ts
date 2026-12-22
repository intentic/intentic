import { join } from "node:path";
import type { Logger } from "pino";
import { startPeriodic } from "@intentic/base/async";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { inBackground } from "./background-git.js";

// THE DAEMON'S HOUSEKEEPING CLOCK (2026-10-05). A chore that should run hourly or daily, not only at boot, and not
// again at every boot of a sandbox that restarts more often than that: when each chore last started is kept on the
// history volume, so a restart storm does not run a daily `git gc` once per restart. One tick looks at every chore;
// a chore runs when its interval has passed since it last started and its own `when` says now is a good time (no live
// turns, typically), and one chore never runs twice at once. The start is recorded before the chore runs, so one that
// throws, or that kills the daemon, waits out its interval rather than running again at the next tick.

const ChoreClockSchema = z.object({
    // Epoch ms each chore last started, by its name.
    ran: z.record(z.string(), z.number()),
});
export const choreClockDocument = defineDocument({
    root: "history",
    path: "chore-clock.json",
    // When each housekeeping chore last ran, so a restart does not run a daily one again; a moved
    // sandbox runs each once at its first boot.
    portability: "derived",
    schema: ChoreClockSchema,
});
type ChoreClockFile = z.infer<typeof ChoreClockSchema>;

// A clock nothing has run on yet, which is also what an unreadable one reads as.
const emptyClock = (): ChoreClockFile => ({ ran: {} });

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

// How often the clock looks, and how long after boot it first does: boot's own work (installs, the first turns) goes
// first.
const TICK_MS = 5 * 60_000;
const WARMUP_MS = 2 * 60_000;

export interface Chore {
    // Its key on the clock; renaming one runs it at once, once.
    readonly name: string;
    readonly everyMs: number;
    // Whether now is a good time; absent is always. Read at every tick, so a chore held back runs at the first one that
    // passes.
    readonly when?: () => boolean;
    // Logs what it did itself; a throw is logged here and spends the interval. `sinceMs` is how long ago it last started,
    // undefined on its first run: more than its interval says the sandbox was off meanwhile.
    readonly run: (sinceMs?: number) => Promise<void>;
}

export interface ChoreClockDeps {
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "warn">;
    readonly now?: () => number;
    readonly tickMs?: number;
    readonly warmupMs?: number;
}

export interface ChoreClock {
    // One look at every chore, resolved once each that was due has finished; exposed for tests.
    readonly tick: () => Promise<void>;
    readonly stop: () => void;
}

// Whether a chore last started at `lastRan` is due at `now`; a clock that reads the future (a clock step back) is due.
export const choreDue = (lastRan: number | undefined, everyMs: number, now: number): boolean =>
    lastRan === undefined || now < lastRan || now - lastRan >= everyMs;

export const startChoreClock = (deps: ChoreClockDeps, chores: readonly Chore[]): ChoreClock => {
    const now = deps.now ?? Date.now;
    const file = openDocument(choreClockDocument, join(deps.historyRoot, choreClockDocument.path), { fallback: emptyClock });
    const running = new Set<string>();
    const runOne = async (chore: Chore): Promise<void> => {
        running.add(chore.name);
        try {
            const at = now();
            let last: number | undefined;
            await file.update((current) => {
                last = current.ran[chore.name];
                return { ran: { ...current.ran, [chore.name]: at } };
            });
            // Its git counted as `bg chore.<name>`: a chore's name is a word the code spells, like every caller's.
            await inBackground(`chore.${chore.name}`, () => chore.run(last === undefined ? undefined : at - last));
        } catch (error) {
            deps.logger.warn({ err: error, chore: chore.name }, "housekeeping: a chore failed, it runs again after its interval");
        } finally {
            running.delete(chore.name);
        }
    };
    const tick = async (): Promise<void> => {
        const { ran } = await file.read().catch(() => emptyClock());
        const due = chores.filter((chore) => !running.has(chore.name) && choreDue(ran[chore.name], chore.everyMs, now()) && (chore.when?.() ?? true));
        await Promise.all(due.map(runOne));
    };
    // allow(product-polling): the housekeeping clock: hourly and daily chores on the wall clock, each held by its own `when` read at each tick.
    const loop = startPeriodic({
        warmupMs: deps.warmupMs ?? WARMUP_MS,
        everyMs: deps.tickMs ?? TICK_MS,
        // Not awaited: the clock keeps one run per chore itself, so a daily chore still going must not hold back an
        // hourly one that falls due meanwhile, which skipping the whole tick would.
        run: () => {
            void tick();
        },
    });
    return {
        tick,
        stop: () => loop.dispose(),
    };
};
