import type { Services } from "../../composition.js";
import { awaitingWake, resting } from "../actor/conversation-state.js";
import { waitingOf } from "../actor/conversation-queue.js";
import { subagentCountsOf } from "../actor/subagent-roster.js";
import { endingStatus, isIsolated, reposOf, worktreeOf } from "../registry/agents-store.js";
import { mainTreeRepos } from "./branch/branch-repos.js";

// A message booked to go after another conversation's work (AgentTurn.sendAfter) waits on two readings of that other
// conversation, both made here: whether it can be waited for at all, asked once at the booking, and whether its work
// is in the workspace now, asked at the booking and by every resume pass after it (turn-resume.ts, releaseBooked).
// Read from what the daemon holds, never from an event: a pass after a restart reads the same answer a live one would.

type Readers = Pick<Services, "agents" | "conversations">;

/** Why `waiter` cannot wait for conversation `id` whatever for: that one waits for it already, so neither would ever go. */
export const alreadyWaits = (services: Pick<Services, "conversations">, id: string, waiter: string): string | undefined =>
    // Any message of its booked for after the asker's work: each message carries its own booking.
    services.conversations.queued(id).items.some((item) => item.after?.conversationId === waiter)
        ? "that conversation already waits for this one: one of the two has to go first"
        : undefined;

// Whether conversation `id` is at work, or about to be with nobody pressing anything: a turn running, unwinding, landing or
// resuming (a card parked on it included, since its turn is live while one waits), or something armed to wake it (a watch,
// a job its turn left running, the sandbox's or an agent's words).
const atWork = (services: Readers, id: string): boolean => {
    const state = services.conversations.state(id);
    return state !== undefined && (!resting(state) || state.turn.resuming || state.turn.landing || awaitingWake(state));
};

/**
 * Why conversation `waiter` cannot wait for conversation `id`, or undefined when it can: one that does not exist, is
 * archived (nothing of it will land), is a spawned child (whose work lands into the agent that started it rather than
 * the workspace, which is the agent to wait for instead), or itself waits for `waiter`, so neither would ever go.
 */
export const unwaitable = (services: Pick<Services, "agents" | "conversations">, id: string, waiter: string): string | undefined => {
    const entry = services.agents.entry(id);
    if (entry === undefined) {
        return `there is no conversation "${id}" to wait for`;
    }
    if (entry.archivedAt !== undefined) {
        return "that conversation is archived, so nothing of it will land";
    }
    if (worktreeOf(entry)?.parent !== undefined) {
        return "that agent's work lands into the agent that started it: wait for that one instead";
    }
    return alreadyWaits(services, id, waiter);
};

// When work of this conversation last reached the workspace (ms), or 0 for never: a land into a parent's checkout is not
// the workspace, and a workspace conversation has no land of its own.
const landedAt = (entry: NonNullable<ReturnType<Services["agents"]["entry"]>>): number =>
    worktreeOf(entry)?.landedInto === undefined ? Math.max(0, ...mainTreeRepos({ ...worktreeOf(entry), repos: reposOf(entry) }).map((repo) => repo.landedAt ?? 0)) : 0;

/**
 * Whether conversation `id` has finished and all of its work is in the workspace, so what waits for it may go. Nothing
 * running, held or armed to run again by itself, and nothing of its own still waiting to go; nothing left on its branch
 * to land and no land standing broken; and its last turn ended clean, or work of its landed after `since` (the booking):
 * a person landing what a stopped or failed turn left is that work being in, but a failure nobody acted on is not. A
 * conversation that is gone or archived never reads as landed: what waits on it is the person's to send or take back.
 */
export const workLanded = (services: Readers, id: string, since: number): boolean => {
    const entry = services.agents.entry(id);
    if (entry === undefined || entry.archivedAt !== undefined) {
        return false;
    }
    if (atWork(services, id) || services.conversations.queued(id).items.length > 0) {
        return false;
    }
    const standing = services.agents.standingOf(id);
    if (standing === "ready" || standing === "conflict") {
        return false;
    }
    if (entry.landing.failure !== undefined && entry.landing.failure.check !== true) {
        return false;
    }
    return endingStatus(entry.ending) === "idle" || landedAt(entry) > since;
};

/** The repositories a conversation's work lands in, whose version commits a follow-up waits for before it starts. */
export const landingRepos = (services: Pick<Services, "agents">, id: string): readonly string[] => {
    const entry = services.agents.entry(id);
    return entry === undefined ? [] : reposOf(entry).map((repo) => repo.repo);
};

// A message booked to go after another conversation's TURN (AgentTurn.sendAfterTurn), not its land: what a code review or
// a test pass booked on a session still at work waits by, so it starts the moment that work holds still, finished and
// unlanded. Like the land's, two readings of the other conversation made here, from what the daemon holds and never
// from an event: whether it can be waited for at all, asked once at the booking, and whether it rests now, asked at the
// booking and by every resume pass after it (booked-release.ts), which a turn settling wakes (resume-nudges.ts).

/**
 * Why conversation `waiter` cannot wait for conversation `id`'s turn, or undefined when it can: one that does not exist,
 * is archived (no turn of it will end), works in the shared workspace (it has no work of its own a turn could leave to
 * look at), or itself waits for `waiter`, so neither would ever go. A spawned child may be waited for: its turn ends
 * like any other, whoever its work lands into.
 */
export const turnUnwaitable = (services: Readers, id: string, waiter: string): string | undefined => {
    const entry = services.agents.entry(id);
    if (entry === undefined) {
        return `there is no conversation "${id}" to wait for`;
    }
    if (entry.archivedAt !== undefined) {
        return "that conversation is archived, so no turn of it will end";
    }
    if (!isIsolated(entry)) {
        return "that conversation works in the shared workspace, with no work of its own for a turn to leave: wait for a time instead";
    }
    return alreadyWaits(services, id, waiter);
};

/**
 * Whether conversation `id` rests at the end of a turn that finished, with work of its own to look at, so what waits on
 * its turn may go: nothing running, unwinding, landing or resuming; no card parked (a question, a permission, a plan: the
 * turn is still live while one waits); nothing armed to wake it (a watch, a job its turn left running, the sandbox's or
 * an agent's words) and no words of its own waiting to go, any of which is the same work going on; no subagent of its
 * still at work, whose report wakes it; its last turn ended clean, not stopped, failed or held on a spent allowance; no
 * checklist left open, which is a turn that stopped short of its own plan; and work on its branch or landed from it,
 * since a review of nothing reads nothing. A conversation gone or archived never rests so: what waits on it is the
 * person's to send or take back.
 */
export const turnRested = (services: Readers, id: string): boolean => {
    const entry = services.agents.entry(id);
    if (entry === undefined || entry.archivedAt !== undefined || !isIsolated(entry)) {
        return false;
    }
    if (atWork(services, id)) {
        return false;
    }
    // Only the words that go as soon as it is free: one of its own booked for tomorrow is not this turn going on.
    if (waitingOf(services.conversations.queued(id)).length > 0) {
        return false;
    }
    if (subagentCountsOf(services.conversations, id).running > 0) {
        return false;
    }
    if (entry.ending.kind !== "idle" || entry.unfinished !== undefined) {
        return false;
    }
    const standing = services.agents.standingOf(id);
    return standing === "ready" || standing === "conflict" || standing === "landed";
};

/**
 * Whether conversation `id` is over for now, however it ended, so the next of a batch that runs a few at a time may go
 * (AgentTurn.sendAfterEnd): nothing of it at work, no subagent of its either, and no words of its own still to go, booked
 * ones included, since one that waits its own turn has not started. A failed, stopped or refused one counts, and so does
 * one gone or archived: none of them holds a place the next could take. One a spent allowance stopped counts too: what
 * goes next onto that account is booked for its reopen before it starts (allowance-gate.ts).
 */
export const isOver = (services: Readers, id: string): boolean => {
    const entry = services.agents.entry(id);
    return (
        entry === undefined ||
        entry.archivedAt !== undefined ||
        (!atWork(services, id) && services.conversations.queued(id).items.length === 0 && subagentCountsOf(services.conversations, id).running === 0)
    );
};
