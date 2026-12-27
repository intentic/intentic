import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import { waitGlyph } from "../../../../models/agent-status/agentStatus-clock";
import { agentStandingMeta } from "../../../../models/agent-status/agentStatus-meta";
import { cardLead, type LeadReading } from "../../../../models/agent-status/cardLead";
import { fleetAgent } from "../../../../testing/fleetAgent";

const NOW = 1_000_000;

const lead = (over: Partial<AgentSummary>, read: Partial<Pick<LeadReading, `opener`>> = {}): string => {
    const agent = fleetAgent(`a1`, over);
    const drawn = cardLead({ agent, standing: agentStandingMeta(agent), waits: waitGlyph(agent, NOW), quiet: false, ...read });
    return drawn.kind === `mark` ? drawn.icon : drawn.kind;
};

const list = (done: number, total: number) => ({ checklist: { done, total } });
const watches = [{ id: `w1`, note: `CI run 4821`, intervalSeconds: 60, deadlineAt: NOW + 60_000 }];
const send = { next: { kind: `send`, at: NOW + 60_000, count: 1 } } as const;
const resend = { status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at: NOW + 60_000 } } as const;
const question = { ...NO_ATTENTION, question: true };

// One mark says how a session stands, so what is most pressing about it has to win the seat.
it.each<[string, Partial<AgentSummary>, string]>([
    [`a turn at work`, { status: `running` }, `live`],
    [`a turn at work through a list`, { status: `running`, ...list(2, 5) }, `steps`],
    [`a turn whose list is one item, the work itself`, { status: `running`, ...list(0, 1) }, `live`],
    [`a turn parked on a question, list or not`, { status: `awaiting`, attention: question, ...list(2, 5) }, `exclamation-circle`],
    [`a finished turn that left the reader something`, { status: `landed`, attention: { ...NO_ATTENTION, leftOpen: true } }, `exclamation-circle`],
    [`a watch, over the list it was reached with`, { status: `idle`, awaitingWake: true, watches, ...list(2, 5) }, `eye`],
    [`a watch, over a message booked for later`, { status: `idle`, awaitingWake: true, watches, ...send }, `eye`],
    [`a message booked for later`, { status: `idle`, ...send }, `clock`],
    [`a spent allowance's resend, over its failure`, resend, `refresh`],
    [`a failure nothing carries on`, { status: `error` }, `exclamation-triangle`],
    [`a clash, whatever it also waits on`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true }, ...send }, `exclamation-triangle`],
    [`landed work`, { status: `landed`, ...list(3, 3) }, `check-circle`],
    [`landed work whose list was left short`, { status: `landed`, ...list(2, 3) }, `steps`],
    [`work waiting to land`, { status: `ready` }, `download`],
])(`starts the line of %s with its mark`, (_name, over, mark) => {
    expect(lead(over)).toBe(mark);
});

it(`starts a routine's line with what opens it, until a run fails or works`, () => {
    const marks = ([`landed`, `idle`, `running`, `error`] as const).map((status) => lead({ status }, { opener: `eye` }));
    expect(marks).toEqual([`eye`, `eye`, `live`, `exclamation-triangle`]);
});
