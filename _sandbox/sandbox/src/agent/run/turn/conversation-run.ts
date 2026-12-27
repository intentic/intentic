import { loopsSignInApart } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { worktreeOf } from "../../../conversations/registry/agents-store.js";
import { onStandingPick } from "../../../conversations/registry/pick/standing-pick.js";
import type { ConversationTurn, DetachedRunOptions, RoutedTurn } from "../../../seams/turn-starter.js";
import { openingRows, openTurnTranscript, recordTurnTranscript, recordUnrecordedRuns, runLogFor } from "../../../sessions/turn-transcript.js";
import { credentialsTravel } from "../../../runners/runner-scheduler.js";
import { withSignedInLoop } from "../decide/signed-in-loop.js";
import { askedRunner } from "../placement/runner-fit.js";
import { offRefusedKey } from "./holds/key-move.js";
import { onItsSession, routeTurn } from "./turn-routing.js";
import type { RunOptions } from "./turn-runs.js";

// Whether the turn, on the loop it names, runs on another machine: its conversation's own, or, for a first turn, the one
// it asks for. One whose sign-in stays here never does (runner-fit.ts).
const boundForRunner = (services: Services, turn: RoutedTurn): boolean => {
    const entry = services.agents.entry(turn.conversationId);
    return credentialsTravel(turn.agent, turn.harness) && (entry === undefined ? askedRunner(turn) : worktreeOf(entry)?.runner) !== undefined;
};

/**
 * What a run of a conversation's turn is made with, whichever door starts it (turn-resume.ts `startConversationTurn`,
 * turn-doors.ts `run`). The run is claimed before anything is awaited, so of two starts in the same moment one holds the
 * conversation and the other is told so, and its starter follows it from its first frame; what the turn runs on is the
 * run's own first question.
 */
export const conversationRun = (
    services: Services,
    sent: ConversationTurn,
    { continues, continuing = false }: Pick<RunOptions, "continues"> & Pick<DetachedRunOptions, "continuing"> = {},
): Pick<RunOptions, "before" | "route" | "opening" | "continues" | "log" | "artifacts" | "transcript"> => ({
    // The record is copied now; the pump waits for it before invoking the provider.
    before: openTurnTranscript(services, sent),
    // On what a person picked for it (standing-pick.ts) for whatever it does not name itself, before its role or run role
    // names the rest, since a pin fills only what the turn left unnamed; then off an API key its
    // conversation's last turn was refused on, onto the sign-in the key is filed under (key-move.ts), then onto a loop its
    // provider is signed in for (signed-in-loop.ts), whose own session it continues rather than the one its sender's loop
    // was asked for. A turn bound for a runner keeps the loop it named, whose sign-in this sandbox lends it. A parked run carried across a restart goes on as itself, and so does the turn its answer starts: a pick
    // made while it was parked is the next turn's, as it would have been without the restart.
    route: async (claimed) => {
        const itself = continues !== undefined || claimed.resume === "answered";
        const picked = itself ? claimed : onStandingPick(claimed, services.agents.entry(claimed.conversationId));
        const routed = await routeTurn(services, picked);
        const placed = continues === undefined ? await offRefusedKey(services, routed) : routed;
        const settles = continues === undefined && loopsSignInApart(placed.agent) && !boundForRunner(services, placed);
        const looped = settles ? await withSignedInLoop(services, placed) : placed;
        return continuing || looped !== placed ? onItsSession(services, looped) : looped;
    },
    opening: (startedAt) => openingRows(sent, services.workspace.root, startedAt),
    ...opt("continues", continues),
    log: runLogFor(services, sent.conversationId),
    artifacts: {
        named: (rows) => services.namedArtifacts.inTurn(sent.conversationId, rows),
        made: (rows) => services.namedArtifacts.madeIn(sent.conversationId, rows),
    },
    // Whatever an earlier run of this conversation could not write goes first, so the record keeps turns in order.
    transcript: async (rows, steerRows) =>
        (await recordUnrecordedRuns(services, sent.conversationId)) && recordTurnTranscript(services, sent, rows, steerRows),
});
