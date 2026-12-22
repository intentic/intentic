import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { ConversationTurn, DetachedRunOptions } from "../../../seams/turn-starter.js";
import { openingRows, openTurnTranscript, recordTurnTranscript, recordUnrecordedRuns, runLogFor } from "../../../sessions/turn-transcript.js";
import { offRefusedKey } from "./holds/key-move.js";
import { onItsSession, routeTurn } from "./turn-routing.js";
import type { RunOptions } from "./turn-runs.js";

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
): Pick<RunOptions, "before" | "route" | "opening" | "continues" | "log" | "transcript"> => ({
    // The record is copied now; the pump waits for it before invoking the provider.
    before: openTurnTranscript(services, sent),
    // Named by its role or run role, since a pin fills only what the turn left unnamed; then off an API key its
    // conversation's last turn was refused on, onto the sign-in the key is filed under (key-move.ts). A parked run carried
    // across a restart goes on as itself.
    route: async (claimed) => {
        const routed = await routeTurn(services, claimed);
        const placed = continues === undefined ? await offRefusedKey(services, routed) : routed;
        return continuing ? onItsSession(services, placed) : placed;
    },
    opening: (startedAt) => openingRows(sent, services.workspace.root, startedAt),
    ...opt("continues", continues),
    log: runLogFor(services, sent.conversationId),
    // Whatever an earlier run of this conversation could not write goes first, so the record keeps turns in order.
    transcript: async (rows, steerRows) =>
        (await recordUnrecordedRuns(services, sent.conversationId)) && recordTurnTranscript(services, sent, rows, steerRows),
});
