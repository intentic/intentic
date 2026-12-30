import type { Services } from "../../../composition.js";
import { appendCommandRuns } from "../../../logs/command-runs-log.js";
import { type NoteUsesDeps, recordTurnNotes } from "../../../notes/note-uses.js";
import { recordTurnSkills, type SkillTrialsDeps } from "../../../results/skill-trials.js";
import { readSettledUsage } from "../frames/settled-usage.js";
import type { TurnActivity } from "../frames/frame-effects.js";
import type { ReachFrames } from "../../verification/agent-reach.js";
import type { SettlementPlan } from "./turn-settlement.js";
import { liveRunOf } from "../../../conversations/actor/conversation-holdings.js";

// Carries a settlement plan out in the order a turn's exit always has: the resume records first, then the rows and
// re-reads, each fire-and-forget with its own named failure line. Nothing here runs a check or sends the turn back to
// work: the model decides when it is done, and CI checks what the owner pushes.

// Tells the conversation what the turn's exit leaves the resume pass: a held turn, or proof the run got somewhere.
const recordResumes = (deps: Pick<Services, "conversations">, { hold }: SettlementPlan): void => {
    if (hold?.kind === "held") {
        deps.conversations.send(hold.held.input.conversationId, { kind: "turn-held", held: hold.held });
    } else if (hold?.kind === "got-somewhere") {
        deps.conversations.send(hold.conversationId, { kind: "turn-got-somewhere" });
    }
};

export const performSettlement = (
    deps: Pick<Services, "usage" | "headroom" | "events" | "logger" | "conversations" | "cliProxy" | "config" | "claudeStore" | "runnerParent"> &
        NoteUsesDeps &
        SkillTrialsDeps,
    plan: SettlementPlan,
    turn: {
        // Appends one of the turn's own rows to the activity log.
        readonly record: (event: TurnActivity) => void;
        // Records the outbound calls whose results never arrived.
        readonly flush: () => void;
        // Takes what the frames say of where the work went, for the placement's close to finish reading and note.
        readonly reach?: (frames: ReachFrames) => void;
    },
): void => {
    recordResumes(deps, plan);
    // Before the settle that files it: the actor keeps it with the turn's other readings until then.
    if (plan.proof !== undefined) {
        deps.conversations.send(plan.proof.conversationId, { kind: "proof-noted", proof: plan.proof.proof });
    }
    if (plan.reach !== undefined) {
        turn.reach?.(plan.reach);
    }
    turn.record(plan.completion);
    // Before the run ends, so the row lands in the transcript the receipt is drawn from.
    if (plan.timeNotice !== undefined) {
        liveRunOf(deps.conversations, plan.timeNotice.conversationId)?.note(plan.timeNotice.row);
    }
    if (plan.headroomRefresh !== undefined) {
        void deps.headroom.refresh(plan.headroomRefresh);
    }
    void deps.usage.record(plan.usage).catch((error: unknown) => deps.logger.warn({ err: error }, "usage: ledger append failed"));
    void appendCommandRuns(deps.config.historyRoot, plan.commands).catch((error) => deps.logger.warn({ err: error }, "commands: record append failed"));
    void recordTurnSkills(deps, plan.notes.conversationId, plan.skills).catch((error) => deps.logger.warn({ err: error }, "skills: use count write failed"));
    void recordTurnNotes(deps, plan.notes).catch((error) => deps.logger.warn({ err: error }, "notes: use count write failed"));
    turn.flush();
    // Last and never awaited: the allowance reading must not hold what waits on the turn's settle (frames/settled-usage.ts).
    if (plan.settledUsage !== undefined) {
        void readSettledUsage(deps, plan.settledUsage);
    }
    if (plan.snapshot !== undefined) {
        deps.events.publish("tree.changed", { label: plan.snapshot });
    }
};
