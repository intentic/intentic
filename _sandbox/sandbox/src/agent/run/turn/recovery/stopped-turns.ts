import type { Services } from "../../../../composition.js";
import { recordInterruptedTurn } from "../../../../sessions/turn-transcript.js";
import { consumeEntry, type JournalledTurn } from "../../../../store/journals/turn-journal.js";
import { drawnOf, dropRunLog } from "./cut-turn-rows.js";
import { recordInterrupted } from "./interrupted-ledger.js";

/**
 * A turn a stop had landed on when the restart cut its unwind (the journal row's `run.stopped`): recorded from what it
 * drew, closed as the stop would have closed it, and taken off the journal. It is never run again and its cards stay
 * down, whatever the boot's policy: until 2026-12-29 the stop was held in memory alone, and the turn a person had just
 * stopped ran again. A record that refuses it keeps the entry, stop and all, for the next boot.
 */
export const recordStoppedTurn = async (services: Services, entry: JournalledTurn, now: number): Promise<void> => {
    const { conversationId } = entry.turn;
    const run = entry.run?.id;
    const recorded = await recordInterruptedTurn(services, entry.turn, entry.sessionId ?? entry.turn.sessionId, entry.startedAt, {
        stopped: true,
        drawn: await drawnOf(services, entry),
        run,
    });
    if (!recorded) {
        services.logger.warn({ conversationId, run }, "stopped turn: the record refuses it, kept for the next boot, which leaves it stopped too");
        return;
    }
    await dropRunLog(services, entry);
    await consumeEntry(services, entry);
    services.conversations.send(conversationId, { kind: "cut-stopped" });
    recordInterrupted(services, entry, "it had been stopped, so it is not run again", now);
    services.logger.info({ conversationId, run }, "a turn stopped before the restart is left stopped: the restart had cut its unwind");
};
