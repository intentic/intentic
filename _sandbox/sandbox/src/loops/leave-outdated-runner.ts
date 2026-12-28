import { CONTINUATION_NOTE } from "@intentic/sandbox-contract/events/resume";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import type { Services } from "../composition.js";
import { isSpawnedChild } from "../agent/subagents/children.js";
import { conversationProfile, type PersistedAgent, worktreeOf } from "../conversations/registry/agents-store.js";
import { moveConversationHere, moveHereDeps } from "../runners/move/move-here.js";
import { outdatedRunner, refusedAsOutdated } from "../runners/runner-dispatch.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { loopRunning } from "./loop-runner.js";

/* A CONVERSATION WHOSE RUNNER CANNOT BE BROUGHT UP TO WHAT ITS TURN NEEDS GOES ON HERE (2026-12-28). A turn refused for its
   runner's build has the runner updated first (runners/fleet/runner-updating.ts); one still refused found other turns
   running there, no newer release, or its computer not connected. Until now it
   stopped there until a person pressed Move here and Continue: breeze-4vhr lost two messages other conversations had
   woken it with, and its turn at a shared computer passed. A spawned child has gone on here by itself since 2026-11-17
   (agent/subagents/children.ts runHere); a conversation of its own now does what those two presses did.

   Left as it stopped where moving would cost work, which is a person's to decide: a job of its still running on the
   runner is stopped by a move, and a build without `sync-keeps-work` sends home only what its last turn committed
   (move-here.ts). A loop's round is its loop's to answer. */

const MOVED_BECAUSE = "the runner's build is too old for this chat's next turn, and it could not be updated now";

/** What the reaction reads and does, as plain doors over the daemon's services (leaveOutdatedDeps). */
export interface LeaveOutdatedDeps {
    readonly entryOf: (conversationId: string) => PersistedAgent | undefined;
    // Whether something else has the conversation's next move now: a turn running, words waiting, a loop, or a parent.
    readonly busy: (conversationId: string) => boolean;
    // Whether a move off this runner would cost it work: a job of its still running there, or changes that build keeps.
    readonly losesWork: (conversationId: string, runner: string) => boolean;
    readonly moveHere: (conversationId: string) => Promise<unknown>;
    readonly start: TurnStarter["start"];
    readonly logger: Pick<Logger, "info" | "warn">;
}

const leaveOutdatedDeps = (services: Services): LeaveOutdatedDeps => ({
    entryOf: (conversationId) => services.agents.entry(conversationId),
    busy: (conversationId) =>
        services.conversations.running(conversationId) ||
        services.conversations.queued(conversationId).items.length > 0 ||
        loopRunning(services.conversations, conversationId) ||
        isSpawnedChild(services.conversations, conversationId),
    losesWork: (conversationId, runner) =>
        outdatedRunner(services, runner) !== undefined || (services.conversations.state(conversationId)?.runnerJobs ?? []).some((job) => job.endedAt === undefined),
    moveHere: (conversationId) => moveConversationHere(moveHereDeps(services), conversationId, { kind: "sandbox", why: MOVED_BECAUSE }),
    start: (turn, options) => services.turns.start(turn, options),
    logger: services.logger,
});

/** One settled run: where its runner's build refused it, its conversation is moved here and carried on. Whether it was. */
export const onRunRefused = async (deps: LeaveOutdatedDeps, settled: DomainEventMap["run.settled"]): Promise<boolean> => {
    const { conversationId, failure } = settled;
    if (failure === undefined || settled.stopped === true || settled.rerun !== undefined || !refusedAsOutdated(failure)) {
        return false;
    }
    const entry = deps.entryOf(conversationId);
    const runner = worktreeOf(entry)?.runner;
    if (entry === undefined || entry.archivedAt !== undefined || runner === undefined || deps.busy(conversationId) || deps.losesWork(conversationId, runner)) {
        return false;
    }
    try {
        await deps.moveHere(conversationId);
    } catch (error) {
        // The refusal on its record stands, with the same two ways on for a person.
        deps.logger.warn({ conversationId, err: errorMessage(error) }, "runners: a conversation its runner's build refused could not be moved here");
        return false;
    }
    // As a person's Continue after Move here: no session named, so a fresh one opens, seeded from the record, where the
    // refused turn's words are.
    const started = await deps.start({ ...conversationProfile(entry), conversationId, prompt: CONTINUATION_NOTE, resume: "continued" });
    const carried = started !== "busy" && started !== "archived";
    deps.logger.info({ conversationId, carried }, "runners: a conversation its runner's build refused goes on here");
    return true;
};

// What becomes of each refusal, while it is being decided.
const deciding = new Map<string, Promise<boolean>>();

/** Whether the conversation whose run just settled goes on here, once that is decided: false for one never refused. */
export const goesOnHere = async (conversationId: string): Promise<boolean> => (await deciding.get(conversationId)) ?? false;

/** Subscribes the reaction; boot-schedulers.ts calls it once. */
export const leaveOutdatedRunners = (services: Services): (() => void) => {
    const deps = leaveOutdatedDeps(services);
    return services.events.subscribe("run.settled", async (settled) => {
        const { conversationId } = settled;
        const decided = onRunRefused(deps, settled).catch((cause: unknown) => {
            deps.logger.warn({ conversationId, err: errorMessage(cause) }, "runners: a refused conversation could not be carried on here");
            return false;
        });
        deciding.set(conversationId, decided);
        await decided;
        if (deciding.get(conversationId) === decided) {
            deciding.delete(conversationId);
        }
    });
};
