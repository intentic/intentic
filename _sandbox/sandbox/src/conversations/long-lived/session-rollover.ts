import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { cacheExpired, type FreshStartWhy, LONG_LIVED_FRESH_OVER } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { parentOfActor } from "../../auth/principal.js";
import type { Services } from "../../composition.js";
import type { RoutedTurn } from "../../seams/turn-starter.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { isLongLived } from "./long-lived.js";

// HOW A LONG-LIVED SESSION STAYS AS CHEAP AS AN ORDINARY ONE (long-lived.ts; contract: schemas/providers/handoff.ts
// FreshStartSchema). It is one chat kept for good, so left alone its session grows until the model's window
// forces a compaction, and every call of every turn re-reads all of it first: in this sandbox's spend ledger
// (2026-10-13..27) a turn ending at 100-150k tokens of context cost about $1 on average, one ending at 300-500k about
// $9 (`bench:home` reads the same ledger for homes). So its turn
// opens a fresh session instead of resuming its old one when:
//   budget  its context has reached LONG_LIVED_FRESH_OVER;
//   cold    it has reached half of that and its prompt cache has expired, so resuming would write it all again anyway;
//   asked   its person pressed Start fresh (agents.startFresh);
//   topic   its person started a new topic (agents.newTopic);
//   cleared its person deleted its messages (agents.clearHistory).
// The fresh session opens with a summary a smaller model wrote, where one is set for hand-off summaries (the turn's
// agent/run/turn/holds/turn-continuation.ts asks, and limit-handoff.ts summaryNote writes it), the newest part of the conversation word for word
// (runtime-history.ts), where the work stands (the hand-off's own state note), the subagents it started and what each
// holds (startedWorkNote), and a home's policy again (home/home-policy.ts homeNoteIfDue reads the session being fresh). Its
// transcript keeps every row; a `fresh_start` row says where the model's memory starts over. One that starts a new topic
// opens with none of what was said, only the subagents and the person's standing preferences (agent/providers/standing-preferences.ts), and
// from then on the record it is seeded from begins at that topic (sessions/topic.ts). Any other conversation goes on
// the same way, only never by itself: where its person's message asks (`startFresh`, turn-continuation.ts).

export interface RolloverBasis {
    readonly longLived: boolean;
    // What Start fresh, New topic or Delete messages left for this turn (PersistedAgent.freshPending).
    readonly pending: PersistedAgent["freshPending"];
    // The session the turn would resume; none means it opens fresh anyway, and only a pending ask has anything to say.
    readonly sessionId: string | undefined;
    // A re-run of a held turn, a fork or a cut: each already decides how it goes on, which this does not overrule.
    readonly continuing: boolean;
    readonly contextTokens: number | undefined;
    readonly promptCache: { readonly at: number; readonly ttlMs: number } | undefined;
    // LONG_LIVED_FRESH_OVER; zero never rolls over by size.
    readonly budget: number;
    readonly now: number;
}

/** Why this turn opens a fresh session, or undefined when it resumes the one it has (or its conversation is not long-lived). */
export const rolloverOf = (basis: RolloverBasis): FreshStartWhy | undefined => {
    if (!basis.longLived) {
        return undefined;
    }
    if (basis.pending !== undefined) {
        return basis.pending;
    }
    if (basis.sessionId === undefined || basis.continuing || basis.budget <= 0 || basis.contextTokens === undefined) {
        return undefined;
    }
    if (basis.contextTokens >= basis.budget) {
        return "budget";
    }
    return basis.contextTokens >= basis.budget / 2 && cacheExpired(basis.promptCache, basis.now) ? "cold" : undefined;
};

/** A turn's fresh start, as its preflight carries it out: a long-lived session's, or the one a message to any conversation asked for. */
export interface Rollover {
    readonly why: FreshStartWhy;
    // The context the old session had grown to, where a turn measured it.
    readonly from: number | undefined;
}

/**
 * Whether this turn of a long-lived conversation starts fresh, and how: undefined for any other conversation, and for a
 * turn a held turn's own hand-off already decides (`way`). A person's ask stands until the fresh session opens
 * (`freshStartTaken`), so a turn refused or stopped on its way there leaves it for the next.
 */
export const longLivedRollover = (
    services: Pick<Services, "agents">,
    input: RoutedTurn,
    basis: { readonly contextTokens: number | undefined; readonly promptCache: RolloverBasis["promptCache"] } | undefined,
    handedOff: boolean,
): Rollover | undefined => {
    const entry = handedOff ? undefined : services.agents.entry(input.conversationId);
    if (entry === undefined) {
        return undefined;
    }
    const why = rolloverOf({
        longLived: isLongLived(entry.identity),
        pending: entry.freshPending,
        sessionId: input.sessionId,
        continuing: input.resume !== undefined || input.forkOf !== undefined || input.resumeAt !== undefined,
        contextTokens: basis?.contextTokens,
        promptCache: basis?.promptCache,
        budget: LONG_LIVED_FRESH_OVER,
        now: Date.now(),
    });
    return why === undefined ? undefined : { why, from: why === "budget" || why === "cold" ? basis?.contextTokens : undefined };
};

/** Takes the ask off a conversation whose fresh session is opening, so the turn after it resumes that session. */
export const freshStartTaken = async (services: Pick<Services, "agents" | "logger">, conversationId: string): Promise<void> => {
    if (services.agents.entry(conversationId)?.freshPending === undefined) {
        return;
    }
    try {
        await services.agents.setFreshPending(conversationId, undefined);
    } catch (error) {
        services.logger.warn({ err: error, conversationId }, "long-lived: the fresh start it asked for could not be marked taken");
    }
};

export const STARTED_WORK_NOTE_TITLE = "Your subagents and where their work stands";

// How many of its subagents the note names, newest first: the work in hand, not its history.
const WORK_NOTE_KEPT = 30;

const stageWords = (status: AgentSummary["status"]): string => {
    switch (status) {
        case "running":
        case "resuming":
        case "stopping":
        case "landing":
            return "working";
        case "ready":
            return "finished, its work held on its branch for you to judge and merge";
        case "landed":
            return "merged";
        case "conflict":
            return "finished, its work clashes with yours: held";
        case "error":
            return "its last turn failed";
        case "awaiting":
            return "waiting on an answer";
        default:
            return status;
    }
};

const kindWords = (agent: AgentSummary): string => (agent.fresh === undefined ? "" : agent.fresh.kind === "review" ? " (review)" : agent.fresh.kind === "test" ? " (test)" : "");

/**
 * The subagents a conversation started, and where each one's work stands: what a fresh session cannot remember starting, and
 * acts on by id. Undefined when it started none, or none is still on the board.
 */
export const startedWorkNote = (services: Pick<Services, "agents">, conversationId: string): TurnNote | undefined => {
    const started = services.agents
        .list()
        .filter((agent) => agent.archivedAt === undefined && (parentOfActor(agent.startedBy) === conversationId || agent.fresh?.by === conversationId))
        .toSorted((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, WORK_NOTE_KEPT);
    if (started.length === 0) {
        return undefined;
    }
    const lines = started.map((agent) => `- ${agent.id}${kindWords(agent)} · ${agent.title ?? "untitled"} · ${stageWords(agent.status)}`);
    return {
        title: STARTED_WORK_NOTE_TITLE,
        text: `This session opened fresh, so the subagents you started earlier are listed here rather than remembered, newest first. Act on them by id as before (wait, send, answer, merge).\n${lines.join("\n")}`,
        carries: "work",
    };
};
