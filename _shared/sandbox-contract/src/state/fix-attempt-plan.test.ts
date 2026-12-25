import { ciFixConversationId, fixAttemptId } from "../ids/conversation-ids.js";
import type { AgentSummary } from "../schemas/agents.js";
import { type FixAttemptPlan, planFixAttempt } from "./fix-attempt-plan.js";

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const BASE = ciFixConversationId(`web`, 41);

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    attention: { ...NO_ATTENTION },
    updatedAt: 1_000,
    ...over,
});

// `running` unless the case says otherwise; a roster of the base attempt alone.
const roster = (over: Partial<AgentSummary>): AgentSummary[] => [agent(BASE, over)];
const SECOND = fixAttemptId(BASE, 2);

test.each([
    [`nobody on the failure: attempt 1, under the failure's own id`, [], [], { kind: `new`, conversationId: BASE, attempt: 1 }],
    // Re-minting an archived attempt's id would un-archive it.
    [`an archived attempt is skipped over, not resurrected`, [], [BASE], { kind: `new`, conversationId: SECOND, attempt: 2 }],
    [`a landed attempt is closed`, roster({ status: `landed` }), [], { kind: `new`, conversationId: SECOND, attempt: 2 }],
] satisfies [string, AgentSummary[], string[], FixAttemptPlan][])("a plain press with %s", (_case, agents, archived, plan) => {
    expect(planFixAttempt(BASE, agents, archived)).toEqual(plan);
});

// A second agent beside a live one is the race the derived id exists to prevent; the press opens the live one instead.
// An attempt turned away at the door never received the evidence a nudge to carry on would point back at.
test.each([
    [`running`, { status: `running` }, `busy`],
    [`awaiting`, { status: `awaiting` }, `busy`],
    [`ready`, { status: `ready` }, `busy`],
    [`out of allowance, a wait rather than an ending`, { status: `error`, failureCode: `rate_limit` }, `busy`],
    [`ended`, { status: `error`, failure: `no capacity` }, `continue`],
    [`turned away at the door`, { status: `error`, failureCode: `sandbox-memory-low` }, `resend`],
] satisfies [string, Partial<AgentSummary>, string][])("a plain press and Continue on an attempt that is %s", (_case, over, kind) => {
    for (const press of [undefined, `continue`] as const) {
        expect(planFixAttempt(BASE, roster(over), [], press)).toMatchObject({ kind, conversationId: BASE });
    }
});

test("start over retires the latest attempt and numbers the next past it", () => {
    const plan = planFixAttempt(BASE, [agent(BASE, { status: `stopped` }), agent(SECOND, { status: `error` })], [], `start-over`);
    expect(plan).toEqual({ kind: `start-over`, retire: SECOND, stopFirst: false, conversationId: fixAttemptId(BASE, 3), attempt: 3 });
});

// The archive refuses a running turn; a parked one is already still.
test.each([
    [`running`, true],
    [`awaiting`, false],
] as const)("starting over on an attempt that is %s stops it first: %s", (status, stopFirst) => {
    expect(planFixAttempt(BASE, roster({ status }), [], `start-over`)).toMatchObject({ kind: `start-over`, retire: BASE, stopFirst });
});
