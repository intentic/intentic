import type { TurnNote,TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { FreshStart, HandedOff, HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../../composition.js";
import { HOME_SUMMARY_INSTRUCTIONS } from "../../../../conversations/home/home-summary.js";
import { longLivedRollover, type Rollover, startedWorkNote } from "../../../../conversations/long-lived/session-rollover.js";
import { roleModelIsSet } from "../../../models/role-model.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import type { AgentExecutionContext } from "../../../../workload/agent-execution.js";
import { preferencesIn } from "../../../../sessions/topic.js";
import { runtimeHistoryNote } from "../../../../sessions/vocabulary/runtime-history.js";
import { opt } from "../../../../opt.js";
import { continuationHelperNote } from "../../../subagents/recovery/lost-helpers.js";
import { FRESH_SUMMARY_INSTRUCTIONS, summaryNote } from "../../../providers/limit-handoff.js";
import { standingPreferences } from "../../../providers/standing-preferences.js";
import { type ColdTrimBasis, resumeTrimTurn } from "../cold-trim.js";
import type { TurnExperimentStamps } from "../turn-plan.js";
import { carriedHandoff, withoutSession } from "./handoff-way.js";
import type { HeldTurn } from "./held-turn.js";

// HOW A TURN GOES ON FROM WHAT CAME BEFORE IT, where that is more than resuming its session: a spent allowance's held
// turn carried, trimmed or summarised (holds/handoff-way.ts), a large cold session trimmed (cold-trim.ts), or a
// conversation starting fresh: a long-lived one by its own rules (conversations/long-lived/session-rollover.ts), any other
// where the message asks (`startFresh`). Each is decided before the turn reaches the runtime's store; this is where the turn the store is
// asked about is cut, and what the fresh session it opens is told.

type Trimmed = Awaited<ReturnType<typeof resumeTrimTurn<RoutedTurn>>>;

/** A fresh start as this turn carries it out: why, whose chat it is, and whether a model is set to write its summary. */
export type FreshContinuation = Rollover & { readonly home: boolean; readonly summarize: boolean };

// The fresh session a message asked for (`startFresh`), on any conversation. The turn already names no session for it
// (registry/routing.ts sessionFor): one that names one is a re-run going on in the fresh session it had opened. A
// conversation no turn has run in yet has nothing to leave.
const askedRollover = (services: Pick<Services, "agents">, input: RoutedTurn, handedOff: boolean): Rollover | undefined => {
    if (handedOff || input.startFresh !== true || input.sessionId !== undefined) {
        return undefined;
    }
    const turns = services.agents.entry(input.conversationId)?.totals.turns ?? 0;
    return turns === 0 ? undefined : { why: "asked", from: undefined };
};

/** Whether this turn starts its conversation fresh (above), and whether a summary can be written for it. */
export const freshContinuationOf = async (
    services: Services,
    input: RoutedTurn,
    basis: ColdTrimBasis | undefined,
    handedOff: boolean,
): Promise<FreshContinuation | undefined> => {
    const rollover = longLivedRollover(services, input, basis, handedOff) ?? askedRollover(services, input, handedOff);
    if (rollover === undefined) {
        return undefined;
    }
    const home = services.agents.entry(input.conversationId)?.identity.home === true;
    return { ...rollover, home, summarize: await roleModelIsSet(services, "handoff-summary") };
};

/** The copy of the session a turn resumes, written before the store is asked; a turn starting fresh trims nothing. */
export const continuationTrim = (
    services: Services,
    input: RoutedTurn,
    settings: SandboxSettings,
    held: HeldTurn | undefined,
    basis: ColdTrimBasis | undefined,
    way: HandoffMode | undefined,
    rollover: FreshContinuation | undefined,
): Promise<Trimmed> =>
    rollover === undefined ? resumeTrimTurn(services, input, settings, held, basis, way) : Promise.resolve({ turn: input, event: undefined, stamps: {}, cold: false });

/** The turn as the store is asked about it: a summary opens a fresh session, and so does a fresh start. */
export const continuationInput = (turn: RoutedTurn, way: HandoffMode | undefined, rollover: FreshContinuation | undefined): RoutedTurn =>
    way === "summary" || rollover !== undefined ? withoutSession(turn) : turn;

export interface Continuation {
    // What a fresh session opens with beside the record: the summary, the preferences its topic was opened with, then the
    // subagents it started.
    readonly notes: readonly TurnNote[];
    readonly handedOff: HandedOff | undefined;
    // How it started fresh, where it did, and the latest messages its prompt opens on as the chat shows them: no note of
    // the request's, which already holds them (withRuntimeHistory).
    readonly freshStart: { readonly event: FreshStart; readonly carried: readonly TurnNote[] } | undefined;
    readonly stamps: TurnExperimentStamps;
}

interface ContinuationParams {
    readonly input: RoutedTurn;
    // What the session is told of the conversation: none of it for one resumed, or opening a new topic.
    readonly history: readonly TranscriptRow[];
    // The topic a new one leaves (`rollover.why` `topic`), which only its person's standing preferences are read from.
    readonly leaving?: readonly TranscriptRow[];
    readonly localCwd?: string;
    readonly held: HeldTurn | undefined;
    readonly way: HandoffMode | undefined;
    readonly rollover: FreshContinuation | undefined;
    readonly resumed: string | undefined;
    readonly delivery: Pick<Trimmed, "event" | "stamps">;
    readonly signal: AbortSignal | undefined;
}

const summaryForContinuation = (services: Services, execution: AgentExecutionContext, params: ContinuationParams) => {
    const { input, history, held, way, rollover } = params;
    return (way === "summary" || rollover?.summarize === true) && history.length > 0
            ? summaryNote(services, execution, {
                  conversationId: input.conversationId,
                  rows: history,
                  contextTokens: rollover?.from ?? held?.contextTokens,
                  signal: params.signal,
                  ...opt("spentProvider", held?.reason === "limit" ? withRuntimeDefaults(held.input).agent : undefined),
                  ...opt("instructions", rollover === undefined ? undefined : rollover.home ? HOME_SUMMARY_INSTRUCTIONS : FRESH_SUMMARY_INSTRUCTIONS),
              })
            : undefined;
};

// The person's standing preferences the session opens with: read from the topic being left, or the ones its own was opened with.
const preferencesFor = async (
    services: Services,
    execution: AgentExecutionContext,
    { input, history, leaving, rollover, signal }: ContinuationParams,
): Promise<Awaited<ReturnType<typeof standingPreferences>>> =>
    rollover?.why === "topic"
        ? standingPreferences(services, execution, { conversationId: input.conversationId, rows: leaving ?? [], written: rollover.summarize, signal })
        : opt("note", preferencesIn(history));

/** What the session the turn opens is told of how it goes on, and the frame and ledger stamps that say so. */
export const continuationOf = async (
    services: Services,
    execution: AgentExecutionContext,
    params: ContinuationParams,
): Promise<Continuation> => {
    const { input, held, way, rollover, delivery } = params;
    const helpers = await continuationHelperNote(services, params);
    const summarized = await summaryForContinuation(services, execution, params);
    const preferences = await preferencesFor(services, execution, params);
    if (rollover === undefined) {
        return {
            notes: [summarized?.note, preferences.note, helpers].filter((note): note is TurnNote => note !== undefined),
            handedOff: delivery.event ?? summarized?.event ?? carriedHandoff(way, held, params.resumed),
            freshStart: undefined,
            stamps: delivery.stamps,
        };
    }
    // A fresh session cannot remember the subagents it started, which it goes on supervising by id.
    const work = startedWorkNote(services, input.conversationId);
    // What the row says it opened from: the summary, or, on a new topic, the preferences.
    const written = rollover.why === "topic" ? preferences.note : summarized?.note;
    return {
        notes: [summarized?.note, preferences.note, work, helpers].filter((note): note is TurnNote => note !== undefined),
        handedOff: undefined,
        freshStart: {
            event: {
                why: rollover.why,
                ...opt("from", rollover.from),
                ...opt("model", written === undefined ? undefined : (summarized?.event.model ?? preferences.model)),
                summarized: written !== undefined,
            },
            carried: params.history.length === 0 ? [] : [runtimeHistoryNote(params.history, input.conversationId)],
        },
        stamps: { ...delivery.stamps, homeFresh: rollover.why },
    };
};
