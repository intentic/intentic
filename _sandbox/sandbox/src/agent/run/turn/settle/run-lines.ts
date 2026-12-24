import type { LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";

// What a run's accepted and ended log lines say of who started it and how it ended.

// How much of a failure's sentence the ended line keeps: the failure's own line has it whole.
export const ENDED_FAILURE_CHARS = 200;

/**
 * Who or what started a turn, as one word a log line is filtered on: a run carried on after a restart, a re-run (of a
 * restart's cut turn, a parked card's answer, a person's Continue, a held turn), else whoever is speaking.
 */
export const startedByOf = (turn: Pick<TurnInput, "resume" | "speaker">, carried: boolean): string => {
    if (carried) {
        return "rehydrate";
    }
    switch (turn.resume) {
        case undefined:
            break;
        case "restart":
            return "auto-resume";
        case "answered":
            return "answer";
        case "continued":
            return "continue";
        default:
            return `rerun:${turn.resume}`;
    }
    const { speaker } = turn;
    if (speaker === undefined) {
        return "sandbox";
    }
    return speaker.kind === "sandbox" && speaker.source !== undefined ? `sandbox:${speaker.source}` : speaker.kind;
};

// How a run ended, in the word its ended line carries.
export const endingOf = (run: Pick<LiveRun, "departure" | "ranNothing">, stopped: boolean, failure: string | undefined): string => {
    if (run.departure?.calledBack === true) {
        return "unsent";
    }
    if (stopped) {
        return "stopped";
    }
    if (run.ranNothing) {
        return "turned-away";
    }
    return failure === undefined ? "ok" : "failed";
};
