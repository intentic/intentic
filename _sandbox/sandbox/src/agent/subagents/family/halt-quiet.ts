import type { Logger } from "pino";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { JOBS, jobFinished } from "../../tools/jobs/background-jobs.js";
import { stopJob } from "../../tools/jobs/job-fates.js";
import { cancelWatchersFor } from "../../verification/watchers.js";
import type { HeldRecord } from "../../../conversations/actor/conversation-state.js";
import type { HaltedBy } from "../../../conversations/actor/conversation-halt.js";

// WHAT A HALTED CONVERSATION COULD STILL BE WOKEN BY, TAKEN AWAY (conversations/actor/conversation-halt.ts). Run once its turn has stopped, or at once
// for one at rest that waits on a wake of its own: the background jobs it left running are stopped (a server it kept for
// the person stays theirs), every watch it armed or that a job of its was handed to is disarmed, the re-run the sandbox
// booked for it is dropped, a card still reading "resuming" with nothing booked behind it is taken back, and the
// sandbox's words queued for it are taken out. A person's queued words stay: they are the person's to send or take back.
// Each of these is on the record, so a restart afterwards finds nothing to wake it.

export interface HaltQuietDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "state" | "queued">;
    readonly logger: Pick<Logger, "info" | "warn">;
}

/** What quieting a halted conversation took away, by kind. */
export interface Quieted {
    jobs: number;
    watches: number;
    rerun: boolean;
    // A "resuming" its card still showed with nothing booked or running to resume it (withdrawPromise).
    promise: boolean;
    words: number;
    // A runner that could not apply the stop, distinct from jobs/watches already gone.
    unreachable?: boolean;
}

// Its running jobs, less the ones the agent left to the person: those wake nothing and are the person's to stop.
const stopJobs = async (deps: HaltQuietDeps, conversationId: string, by: HaltedBy): Promise<number> => {
    const running = deps.conversations
        .holdings(JOBS)
        .of(conversationId)
        .filter((record) => !jobFinished(record.job) && record.fate !== "handed" && record.fate !== "stopped" && record.kept === undefined);
    const stopped = await Promise.all(running.map((record) => stopJob(deps, record.job, by)));
    return stopped.filter(Boolean).length;
};

// The held turn that could still go again: the active one, else the one set aside with words the door refused, which is
// held again once those are taken back (conversations/actor/turn-failure.ts withdrawRefusal).
const heldHere = (deps: HaltQuietDeps, conversationId: string): HeldRecord | undefined => {
    const resume = deps.conversations.state(conversationId)?.resume;
    return resume?.held ?? resume?.setAside;
};

// The re-run the sandbox booked for it, dropped unless it already fired; one of a person's own turn stays theirs.
const dropRerun = (deps: HaltQuietDeps, conversationId: string): boolean => {
    const held = heldHere(deps, conversationId);
    if (held === undefined || held.fired || held.input.speaker?.kind === "person") {
        return false;
    }
    deps.conversations.send(conversationId, { kind: "resume-dropped", cancelled: true });
    return true;
};

// A card reading "resuming" with no turn running and nothing booked to resume it: the promise is taken back, and the turn
// it promised filed as stopped (held-decide.ts onDropped). A drop takes the promise with it now, but a cancel must end
// whatever a card says goes on: on 2026-11-30 (issue #62) a cancelled child read "resuming" for a day after its retry
// was dropped, while every cancel answered that there was nothing to cancel. A person's own booked re-run stays theirs.
const withdrawPromise = (deps: HaltQuietDeps, conversationId: string): boolean => {
    const state = deps.conversations.state(conversationId);
    const held = heldHere(deps, conversationId);
    if (state?.turn.resuming !== true || state.phase.kind === "running" || (held !== undefined && !held.fired)) {
        return false;
    }
    deps.conversations.send(conversationId, { kind: "resume-dropped", cancelled: true });
    return true;
};

// The sandbox's own words waiting in its queue (a child's report, a watch's wake, a land follow-up).
const dropSandboxWords = (deps: HaltQuietDeps, conversationId: string): number => {
    const sandbox = deps.conversations.queued(conversationId).items.filter((item) => item.voice === "sandbox");
    for (const item of sandbox) {
        deps.conversations.send(conversationId, { kind: "queue-removed", id: item.id, revision: item.revision });
    }
    return sandbox.length;
};

/** Takes away everything that could wake a halted conversation by itself; never throws, since it runs off a cancel. */
export const quietHalted = async (deps: HaltQuietDeps, conversationId: string, by: HaltedBy): Promise<Quieted> => {
    let quieted: Quieted = { jobs: 0, watches: 0, rerun: false, promise: false, words: 0 };
    try {
        // Jobs first: stopping one disarms the watch it was handed to, which then wakes nothing.
        const jobs = await stopJobs(deps, conversationId, by);
        const watches = await cancelWatchersFor(conversationId);
        const rerun = dropRerun(deps, conversationId);
        quieted = { jobs, watches, rerun, promise: !rerun && withdrawPromise(deps, conversationId), words: dropSandboxWords(deps, conversationId) };
    } catch (error) {
        deps.logger.warn({ err: error, conversationId }, "cancel: what could wake the cancelled conversation could not all be taken away");
    }
    if (quieted.jobs + quieted.watches + quieted.words > 0 || quieted.rerun || quieted.promise) {
        deps.logger.info({ conversationId, by, ...quieted }, "cancel: took away what would have woken the cancelled conversation");
    }
    return quieted;
};
