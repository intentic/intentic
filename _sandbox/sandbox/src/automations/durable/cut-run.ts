import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { saidMidTurn } from "../../agent/run/turn/recovery/cut-turn-rows.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { keepRunLog, readRunLog, removeRunLog } from "../../sessions/run-log.js";
import { alreadyRecorded, recordInterruptedTurn, recordUnrecordedRuns, runLogDir } from "../../sessions/turn-transcript.js";
import type { JournalledFire } from "../../store/journals/turn-journal.js";
import { wakeBody } from "../fire/run-fire.js";

// The run a fire was in when the restart cut it, as the boot reads and records it (fire-resume.ts): what a conversation's
// own cut turn gets from the turn journal's pass (agent/run/turn/recovery), for a run only the fire journal knows.

/** How its rows close: as a stop would have closed them, as cut short, or with nothing, a re-fire's own notice following. */
export type CutRunEnd = "stopped" | "interrupted" | "resuming";

/**
 * Whether the fire's run is on the record already: it had ended by itself, its answer given, when the daemon died with the
 * row still standing. (Or an earlier boot recorded it and died before its re-fire, whose one attempt is spent then.) One a
 * refusal ended is on the record as well, and still owed.
 */
export const endedAnswered = async (services: Pick<Services, "transcripts">, { conversationId, run }: JournalledFire): Promise<boolean> =>
    run !== undefined && run.refused !== true && (await alreadyRecorded(services, conversationId, run.id));

// Its prompt as the run was given it, for a record its log cannot open: a re-fire's own opens with the restart's note.
const promptOf = async (services: Pick<Services, "automations">, entry: JournalledFire): Promise<string> => {
    const automation = await services.automations.get(entry.automationId);
    const body = automation === undefined ? "" : wakeBody(automation, entry.payload, entry.late, entry.observed);
    return entry.attempts > 0 ? withResumeNote(body, RESUME_NOTES.restart) : body;
};

// What was said into the run while it ran, less the messages the fire's payload holds: it is handed those again whole.
const saidBesides = (rows: readonly TranscriptRow[] | undefined, payload: string | undefined): string | undefined => {
    const handed = (payload ?? "").split("\n").filter((line) => line !== "");
    return saidMidTurn(rows?.filter((row, at) => at === 0 || !handed.some((line) => row.text.includes(line))));
};

/**
 * Puts a cut run on its conversation's record, from its log, else from its provider's own session, and answers what was
 * said into it that its re-fire should hear. Never throws: a record that refuses it keeps the log for whatever writes
 * there next (sessions/run-log.ts), and the fire goes on, since a wake is owed whatever its history says.
 */
export const recordCutRun = async (services: Services, entry: JournalledFire, end: CutRunEnd): Promise<string | undefined> => {
    const { conversationId, run } = entry;
    try {
        const log = runLogDir(services, conversationId);
        const drawn = (await readRunLog(log, run?.id))?.rows;
        const profile = services.agents.entry(conversationId)?.profile;
        const turn = {
            conversationId,
            prompt: await promptOf(services, entry),
            ...opt("agent", profile?.provider),
            ...opt("harness", profile?.harness),
        };
        // An earlier run the record missed goes down first, so this one lands beneath it.
        const recorded =
            (await recordUnrecordedRuns(services, conversationId)) &&
            (await recordInterruptedTurn(services, turn, entry.sessionId, entry.startedAt, { resuming: end === "resuming", stopped: end === "stopped", drawn, run: run?.id }));
        if (run !== undefined) {
            await (recorded ? removeRunLog(log, run.id) : keepRunLog(log, run.id));
        }
        if (end === "stopped") {
            services.conversations.send(conversationId, { kind: "cut-stopped" });
        }
        return saidBesides(drawn, entry.payload);
    } catch (error) {
        services.logger.warn({ err: error, automation: entry.automationId, conversationId, run: run?.id }, "interrupted fire: what its run had done could not be recorded");
        return undefined;
    }
};
