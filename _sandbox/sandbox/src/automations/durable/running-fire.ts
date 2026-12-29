import type { Services } from "../../composition.js";
import type { JournalledFire } from "../../store/journals/turn-journal.js";
import { perDaemon } from "./daemon-memory.js";

/* A RUNNING FIRE'S JOURNAL ROW, KEPT TRUE WHILE IT RUNS (2026-12-29). The row was written once, as the turn started, and
   held what the fire was set off with; whatever happened after that was in memory alone, so a restart brought back a
   different fire from the one it had cut: without the messages said into it, without the session it was working in, and
   even where a person had already stopped it. What changes that a boot must know is written onto the row here: the run and
   its session (fire/run-fire.ts), a message the turn takes in (listeners.ts), a stop. Each write is the whole row, so
   none can lose another's. It goes when the run is over, and nothing written after that brings it back. */

export interface RunningFire {
    // The row as it stands.
    readonly row: () => JournalledFire;
    // The row with these fields changed, on disk before this answers. False when the journal did not take it, or the fire is
    // over: the change is not kept.
    readonly write: (changes: Partial<JournalledFire>) => Promise<boolean>;
    // The run is over: its row goes, once.
    readonly over: () => Promise<void>;
}

// By the conversation it runs in, where at most one fire runs at a time (fire/automation-fire.ts, FireLanes).
const runningOf = perDaemon(() => new Map<string, RunningFire>());

type Deps = Pick<Services, "automations" | "turnJournal" | "logger">;

/** The fire whose turn runs in this conversation, if one does. */
export const runningFireIn = (services: Pick<Services, "automations">, conversationId: string): RunningFire | undefined => runningOf.of(services).get(conversationId);

/** Files a fire as running, its row written before this answers. A journal that cannot be written throws, as it did. */
export const runningFire = async (services: Deps, started: JournalledFire): Promise<RunningFire> => {
    const { conversationId, automationId } = started;
    const running = runningOf.of(services);
    let row = started;
    let over = false;
    await services.turnJournal.recordFire(row);
    // One write after another, each on the row the last one left: a write the journal refused leaves nothing for the next
    // to carry in.
    let last: Promise<unknown> = Promise.resolve();
    const fire: RunningFire = {
        row: () => row,
        write: (changes) => {
            const written = last.then(async () => {
                if (over) {
                    return false;
                }
                const next = { ...row, ...changes };
                await services.turnJournal.recordFire(next);
                row = next;
                return true;
            });
            const kept = written.catch((error: Error) => {
                services.logger.warn({ err: error, automation: automationId, conversationId }, "turn journal: a running fire's row could not be written, a restart will not know of the change");
                return false;
            });
            last = kept;
            return kept;
        },
        over: async () => {
            if (over) {
                return;
            }
            over = true;
            if (running.get(conversationId) === fire) {
                running.delete(conversationId);
            }
            await last;
            await services.turnJournal
                .clearFire(started.id ?? conversationId)
                .catch((error: Error) => services.logger.warn({ err: error, automation: automationId }, "turn journal: fire not cleared"));
        },
    };
    running.set(conversationId, fire);
    return fire;
};
