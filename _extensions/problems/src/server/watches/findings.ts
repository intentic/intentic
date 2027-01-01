import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { CLEARS_WITHIN_MS } from "../../owed.js";
import type { Finding } from "../../wire.js";
import { agentOn, closingsOn, type Earlier } from "../attempts.js";
import { beforeOf, type Open, type State } from "./state.js";

/* WHAT IS OPEN ON THE CHECKS AND FEEDS, AS FINDINGS, each joined with the agent on it. */

// The step it was left with the last time, which may well be this time's too: the website's build stopped twice in two days
// for one reason, and the second agent was paid to find it again.
const stepBefore = (state: State, open: Open): Finding["before"] => {
    const { conversationId, closedAt, closing } = beforeOf(state, open) ?? {};
    return conversationId === undefined || closing?.step === undefined ? undefined : { conversationId, step: closing.step, why: closing.why, at: closing.at ?? closedAt ?? 0 };
};

/** The agents that were on it before, this time and the last. */
export const earlierOn = (state: State, open: Open): Earlier[] => {
    const before = beforeOf(state, open);
    return [...(before === undefined ? [] : [before]), ...closingsOn(state.closings, open.id)];
};

const findingOf = (state: State, open: Open, roster: readonly AgentSummary[]): Finding => {
    const source = open.told === undefined ? `check` : `feed`;
    const hidden = state.hidden.includes(open.id);
    const agent = agentOn({ base: open.id, roster, closings: state.closings, clearsWithin: CLEARS_WITHIN_MS[source] });
    return {
        id: open.id,
        connection: open.where,
        source,
        sourceId: open.told ?? open.watch,
        kind: source,
        lane: `fix`,
        severity: open.severity === `danger` ? `critical` : open.severity,
        title: open.title,
        short: open.short,
        summary: open.detail.split(`\n`)[0] ?? ``,
        since: open.since,
        link: open.url,
        code: [],
        untrusted: open.detail === `` ? {} : { detail: open.detail },
        agent,
        before: agent === undefined ? stepBefore(state, open) : undefined,
        hidden,
        actions: [`fix`, hidden ? `show` : `hide`],
    };
};

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;

/** Everything open, the worst and the newest first. */
export const findingsOf = (state: State, roster: readonly AgentSummary[]): Finding[] =>
    state.open
        .map((open) => findingOf(state, open, roster))
        .toSorted((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] || (right.since ?? 0) - (left.since ?? 0));
