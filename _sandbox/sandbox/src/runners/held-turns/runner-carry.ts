import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { RESTART_LOSSES, RESUME_NOTES, resumeNoteWith, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { RunnerLetGo } from "./runner-relay.js";

// The one setting the carry-on answers to, as the dispatch's services hold it (runner-dispatch.ts DispatchServices).
export interface CarrySettings {
    readonly sandboxSettings?: { readonly get: () => Promise<{ readonly autoResumeOnRestart?: boolean }> };
}

/* A TURN A RUNNER RESTART CUT GOES ON THERE BY ITSELF (2026-12-15). A turn this sandbox's own restart cuts is run again
   once it is back (autoResumeOnRestart, on by default); one cut by its runner restarting ended "The runner no longer
   holds this turn", and nothing carried it on. Whoever had sent it had to notice and send it again by hand: on
   2026-12-09 omen's runner went down three times in an hour (a crash, then memory), and seven subagents there each lost
   three or four turns in a row, every one sent again by its parent with "your runner restarted, carry on". On 2026-12-14
   two more went the same way, once when an update restarted the runner under a turn sent there minutes after the update
   was asked for (fleet/runner-drain.ts keeps work off a runner being updated now).
   So once the runner is back and says it holds the turn no more, the dispatch does what those parents did, under the
   same answer a restart here gets: what the turn committed comes home, the runner's copy is brought level as for any
   turn, and the turn goes on there in its own session, told the runner restarted under it. At most RESTART_CARRIES
   times per turn, since a turn whose own work takes the runner down would otherwise take it down again; past them, and
   with autoResumeOnRestart off, the turn ends saying so, as before. A turn that never reached the runner (the link
   dropped as it was sent) is simply sent again, which is what its own words always told the reader to do. */
const RESTART_CARRIES = 2;

// The words a turn a runner restart cut goes on with: the restart's own note, and the request again, as a local restart's
// re-run is sent (turn-resume.ts resumedTurn).
export const carriedPrompt = (prompt: string): string => withResumeNote(prompt, resumeNoteWith(RESUME_NOTES.restart, RESTART_LOSSES));

// What the reader is told as the turn goes on there.
export const carriedNotice = (runnerId: string, letGo: RunnerLetGo, carry: number): AgentEvent => ({
    kind: "agent_notice",
    level: "info",
    text:
        letGo.kind === "unsent"
            ? `The link to the runner "${runnerId}" dropped as this turn was sent, before it reached it, so it was sent there again.`
            : `The runner "${runnerId}" restarted while this turn ran there. What the turn committed came back here, and it goes on there in the same session from where it stopped (${carry} of ${RESTART_CARRIES} times a turn goes on by itself after a runner restart).`,
});

// Whether this turn goes on after the runner let go of it, or ends on what it says.
export const carriesOn = async (services: CarrySettings, letGo: RunnerLetGo, carried: number, signal: AbortSignal | undefined): Promise<boolean> => {
    if (signal?.aborted === true || carried >= RESTART_CARRIES) {
        return false;
    }
    if (letGo.kind === "unsent") {
        return true;
    }
    // allow(silent-catch): settings that cannot be read leave the default standing, which carries the turn on.
    const settings = await services.sandboxSettings?.get().catch(() => undefined);
    return settings?.autoResumeOnRestart !== false;
};
