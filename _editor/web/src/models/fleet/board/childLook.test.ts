import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { childAgent } from "../../../testing/fleetAgent";
import type { FleetAgent } from "../useAgents-fleet";
import { providerAccounts } from "../../providers/providerAccounts";
import { childLook } from "./childLook";

const spawned = (over: Partial<FleetAgent> = {}) => childLook(childAgent(`c`, `p`, over), `claude`, `parent-acct`);
const session = (over: Partial<SubagentSession> = {}) =>
    childLook({ id: `task-1`, kind: `subagent`, conversationId: `p`, agentType: `Explore`, status: `running`, startedAt: 1_000, activityAt: 1_000, ...over }, `claude`, `parent-acct`);
const starting = (over: Partial<SubagentSession> = {}) => session({ kind: `spawned`, status: `pending`, ...over });

const none = providerAccounts.value;
afterEach(() => {
    providerAccounts.value = none;
});

it(`says what a child runs on: its own provider and account when spawned, its parent's when in-process`, () => {
    const model = { model: `claude-custom-model`, effort: `high` };
    providerAccounts.value = { ...none, claude: [{ id: `acct-1`, label: `Work`, connectedAt: 1 }, { id: `parent-acct`, label: `Home`, connectedAt: 2 }] };
    expect(spawned({ ...model, account: `acct-1` }).run).toMatchObject({ provider: `claude`, account: `Work`, effort: { label: `High`, rung: 2, rungs: 5 } });
    expect(session(model).run).toMatchObject({ provider: `claude`, account: `Home` });
    // An id this window has no name for would name nothing to a person.
    expect(spawned({ ...model, account: `gone` }).run?.account).toBeUndefined();
    for (const look of [spawned({ provider: `codex`, model: `gpt-x` }), starting({ provider: `codex`, model: `gpt-x` })]) {
        expect(look).toMatchObject({ run: { provider: `codex`, modelId: `gpt-x`, effort: undefined }, titleHint: { title: providerLabel(`codex`) } });
    }
    // Nothing recorded says nothing, rather than a guess.
    expect(spawned().run).toBeUndefined();
});

it(`says what a start waits on in this build's words, never the sandbox's paragraph, and why one that never ran ended`, () => {
    const summary = `Waiting for a seat: 6 of your children are running, the most that may run at once (6).`;
    expect(starting({ summary, waits: { on: `seat`, running: 6, most: 6 } }).hint).toBe(`Starts when a seat frees up`);
    expect(starting({ summary }).hint).not.toBe(summary);
    expect(starting({ status: `failed`, error: `The owner declined.`, endedAt: 2_000 })).toMatchObject({ hint: `The owner declined.`, at: 2_000 });
});

it(`names a review by its kind, keeping its own title in the hover, and what it found`, () => {
    const review = (open: number) => spawned({ fresh: { of: `p`, kind: `review`, at: 1 }, review: { at: 2, source: `claude`, findings: 3, open } });
    expect(review(2)).toMatchObject({ title: `Code review`, titleHint: { title: `agent c` }, fresh: { result: `3 findings`, tone: `warning` } });
    expect(review(0).fresh?.tone).toBe(`neutral`);
    expect(spawned({ fresh: { of: `p`, kind: `ask`, at: 1 } }).title).toBe(`agent c`);
});
