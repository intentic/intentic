import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type AutomationAxes, conditionWatchAxes, LOOP_AXES } from "@intentic/sandbox-contract/schemas/automation-axes";

// WHAT CONVERSATIONS ARMED ON THEMSELVES, as the Automations page lists it beside the saved automations: the condition
// watches an agent armed with `mcp__watch__start` and the loops `agents loop` (or a composer's loop badge) drives. Each
// is an automation of its own conversation (the contract's schemas/automation-axes.ts), read off the board's own list,
// since both live on their conversation and nowhere else. Neither is switched on or off: a watch is stopped, and a loop
// told its round in flight is the last.

interface Of {
    // Stable across reads, for the row's key and the search.
    readonly key: string;
    readonly conversationId: string;
    // What the conversation is called on the board, or its id.
    readonly conversation: string;
    readonly axes: AutomationAxes;
}

export interface StandingWatch extends Of {
    readonly kind: `watch`;
    readonly watchId: string;
    // The agent's own line on what it waits for.
    readonly note: string;
    readonly intervalSeconds: number;
    readonly deadlineAt: number;
    // A time the agent set itself (`mcp__watch__later`): a clock, with nothing it checks on the way there.
    readonly once: boolean;
}

export interface StandingLoop extends Of {
    readonly kind: `loop`;
    readonly goal: string;
    readonly iteration: number;
    readonly maxIterations: number;
}

export type Standing = StandingWatch | StandingLoop;

const titleOf = (agent: Pick<AgentSummary, `id` | `title`>): string => agent.title ?? agent.id;

const loopOf = (agent: AgentSummary): StandingLoop[] =>
    agent.loop?.state !== `running`
        ? []
        : [
              {
                  kind: `loop`,
                  key: `loop:${agent.id}`,
                  conversationId: agent.id,
                  conversation: titleOf(agent),
                  axes: LOOP_AXES,
                  goal: agent.loop.goal,
                  iteration: agent.loop.iteration,
                  maxIterations: agent.loop.maxIterations,
              },
          ];

const watchesOf = (agent: AgentSummary): StandingWatch[] =>
    (agent.watches ?? []).map((watch) => ({
        kind: `watch`,
        key: `watch:${agent.id}:${watch.id}`,
        conversationId: agent.id,
        conversation: titleOf(agent),
        axes: conditionWatchAxes(watch),
        watchId: watch.id,
        note: watch.note,
        intervalSeconds: watch.intervalSeconds,
        deadlineAt: watch.deadlineAt,
        once: watch.once === true,
    }));

/** Every loop running and watch armed on a live conversation: loops first, then watches by the deadline nearest. */
export const standingOf = (agents: readonly AgentSummary[]): Standing[] => {
    const live = agents.filter((agent) => agent.archivedAt === undefined);
    const watches = live.flatMap(watchesOf).toSorted((a, b) => a.deadlineAt - b.deadlineAt);
    return [...live.flatMap(loopOf), ...watches];
};

/** What a standing one is about, in its own words: the watch's note, the loop's goal. */
export const headlineOf = (standing: Standing): string => (standing.kind === `watch` ? standing.note : standing.goal);

/** The page's filter, read over what the row shows: its words and its conversation's name. */
export const standingMatches = (standing: Standing, search: string): boolean => {
    const needle = search.trim().toLowerCase();
    return needle === `` || [headlineOf(standing), standing.conversation, standing.conversationId].some((text) => text.toLowerCase().includes(needle));
};
