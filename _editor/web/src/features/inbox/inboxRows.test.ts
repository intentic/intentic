import type { InboxFinding } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import { launchAgent, launches } from "../../models/fleet/launches/agentLaunches";
import { registry } from "../../models/fleet/useAgents-registry";
import { inboxRows } from "./inboxRows";
import { registerInboxSource } from "./inboxSources";

// Whose move a finding is while its source has yet to read of the agent on it: the roster's word, not the last poll's.

const card = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({ id, status: `running`, provider: `claude`, harness: `native`, updatedAt: 1, attention: NO_ATTENTION, ...over });
const failed: InboxFinding = { id: `web`, facet: `operations`, title: `web deploy failed`, owes: `pull access denied`, move: `you`, severity: `danger`, startsAs: `deploy-fix-web`, fix: { label: `Fix with agent` } };
const known = (stance: NonNullable<InboxFinding["agent"]>["stance"], over: Partial<InboxFinding> = {}): InboxFinding => ({ ...failed, startsAs: undefined, agent: { conversationId: `deploy-fix-web`, stance, label: stance }, ...over });

let held: { dispose: () => void } | undefined;
const now = (finding: InboxFinding): InboxFinding | undefined => {
    held?.dispose();
    held = registerInboxSource(`deployments`, { view: `deployments`, findings: () => [finding], open: () => undefined });
    return inboxRows()[0]?.finding;
};

afterEach(() => {
    held?.dispose();
    held = undefined;
    registry.value = [];
    launches.value = [];
});

// 2026-12-31: a failed deploy stood in Attention with its Fix press for a minute after its agent had started.
it(`takes a finding off the reader as its agent starts, before its source reads of it`, () => {
    expect(now(failed)).toEqual(failed);
    registry.value = [card(`deploy-fix-web`)];
    expect(now(failed)).toMatchObject({ move: `agent`, severity: `warning`, agent: { conversationId: `deploy-fix-web`, stance: `working`, label: `Agent working` }, fix: undefined, owes: undefined });
    // Somebody else's agent, on a problem whose name begins the same.
    registry.value = [card(`deploy-fix-web-shop`)];
    expect(now(failed)).toEqual(failed);
});

it(`takes it off at the sandbox's answer to the press, the roster not yet heard`, async () => {
    const answer = Promise.withResolvers<{ conversationId: string }>();
    const quiet = { here: () => undefined, openBoard: () => undefined, onBoard: () => true, focus: () => undefined, refused: () => undefined };
    const pressed = launchAgent({ title: `Fix web` }, () => answer.promise, quiet);
    expect(now(failed)?.move).toBe(`you`);
    answer.resolve({ conversationId: `deploy-fix-web` });
    await pressed;
    expect(now(failed)?.move).toBe(`agent`);
});

it(`goes by an agent its source knows only while that agent is at work, on the same attempt or the next`, () => {
    registry.value = [card(`deploy-fix-web`)];
    expect(now(known(`ended`))).toMatchObject({ move: `agent`, fix: undefined });
    registry.value = [card(`deploy-fix-web`, { status: `stopped` }), card(`deploy-fix-web_2`)];
    expect(now(known(`ended`))).toMatchObject({ move: `agent`, agent: { conversationId: `deploy-fix-web_2` } });
    // Done, with a step left: its source read that, and the card alone would say a fix is ready.
    const step = known(`needs-you`, { outcome: { step: `Rotate the key.` } });
    registry.value = [card(`deploy-fix-web`, { status: `ready` })];
    expect(now(step)).toEqual(step);
});

it(`leaves the reader's move theirs where the agent that started asks them, on the agent's own card`, () => {
    registry.value = [card(`deploy-fix-web`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } })];
    expect(now(failed)).toMatchObject({ move: `you`, agent: { conversationId: `deploy-fix-web`, stance: `needs-you` }, fix: undefined });
});
