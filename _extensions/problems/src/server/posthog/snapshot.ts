import { fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { CLEARS_WITHIN_MS } from "../../owed.js";
import type { ConnectionState, Finding, FindingLane, FindingSeverity } from "../../wire.js";
import { agentOn, closingsOn, type Earlier } from "../attempts.js";
import type { State } from "./state.js";

/* WHAT THE LAST ROUND OF READING POSTHOG LEFT, joined with the agent on each finding and the owner's snoozes. A finding an
   automation woke on is joined by the conversation that wake opened, when no press started one. */

/** The conversation id every attempt at a finding derives from: two FNV digests of its id, so a finding never needs a
 *  table to find its agent. The prefix is what this extension's conversations wore while it was Product health. */
export const fixBase = (findingId: string): string => `health-${fnvDigest(findingId)}${fnvDigest(`health:${findingId}`)}`;

/** What each attempt at a finding came to, the first one first. */
export const earlierOn = (state: State, findingId: string): Earlier[] => closingsOn(state.closings, fixBase(findingId), state.woken[findingId]);

const LANE_ORDER = { fix: 0, step: 1, decide: 2, setup: 3, watch: 4 } satisfies Record<FindingLane, number>;
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } satisfies Record<FindingSeverity, number>;

// Whichever snooze ends later: PostHog's own (a health issue's, an alert's) or the owner's here.
const snoozeOf = (finding: Finding, state: State): number | undefined => {
    const here = state.snoozed[finding.id];
    if (finding.snoozedUntil === undefined) {
        return here;
    }
    return here === undefined ? finding.snoozedUntil : Math.max(here, finding.snoozedUntil);
};

const joined = (finding: Finding, state: State, roster: readonly AgentSummary[]): Finding => ({
    ...finding,
    agent: agentOn({ base: fixBase(finding.id), roster, closings: state.closings, clearsWithin: CLEARS_WITHIN_MS[finding.source], woken: state.woken[finding.id] }),
    snoozedUntil: snoozeOf(finding, state),
});

const byWeight = (left: Finding, right: Finding): number =>
    LANE_ORDER[left.lane] - LANE_ORDER[right.lane] ||
    SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
    Number(right.cameBack === true) - Number(left.cameBack === true) ||
    (right.lastSeen ?? right.since ?? 0) - (left.lastSeen ?? left.since ?? 0);

/** The findings of the connections on the Connections page now; a removed connection's are not shown. */
export const findingsOf = (state: State, roster: readonly AgentSummary[], connections: readonly string[]): Finding[] => {
    const live = new Set(connections);
    return Object.entries(state.findings)
        .filter(([connection]) => live.has(connection))
        .flatMap(([, held]) => held)
        .map((finding) => joined(finding, state, roster))
        .toSorted(byWeight);
};

/** How the last round of each connection went. */
export const connectionsOf = (state: State, connections: readonly string[]): ConnectionState[] =>
    connections.map((id) => state.connections[id] ?? { id, host: ``, problems: [], wired: false });

/** One finding by id, joined like the rest. */
export const findingIn = (state: State, roster: readonly AgentSummary[], id: string): Finding | undefined => {
    const held = Object.values(state.findings)
        .flat()
        .find((finding) => finding.id === id);
    return held === undefined ? undefined : joined(held, state, roster);
};
