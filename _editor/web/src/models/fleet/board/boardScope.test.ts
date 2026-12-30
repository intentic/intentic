import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { type EffectScope, effectScope, ref, shallowRef } from "vue";
import { projectScope } from "../../../app/projectScope";
import { childAgent, fleetAgent, idsOf } from "../../../testing/fleetAgent";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { type FleetAgent, laneGroups } from "../useAgents-fleet";
import { useBoardScope } from "./boardScope";
import { ownerFilter } from "./ownerFilter";
import { scopeFleet } from "./scopeFleet";

const run = (runId: string, over: Partial<WorkflowRun> = {}): WorkflowRun => ({ runId, state: `running`, steps: [], ...over }) as unknown as WorkflowRun;
const wake = (id: string, conversationId?: string): AutomationApproval => ({ id, automationId: `nightly`, createdAt: 1_000, conversationId });
const step = (id: string, runId: string, startIn: string): FleetAgent =>
    fleetAgent(id, { startIn, workflow: { runId, name: `Review`, step: `first`, index: 0, total: 1 } });

const ME = `me@example.com`;
const ADA = `ada@example.com`;
const inShop = fleetAgent(`shop`, { startIn: `shop`, owner: { email: ADA, since: 1 } });
const elsewhere = fleetAgent(`api`, { startIn: `api`, owner: { email: ME, since: 1 } });
const draft = fleetAgent(`draft`, { status: `draft` });

let effects: EffectScope;
const scopeOf = (fleet: FleetAgent[], over: { runs?: WorkflowRun[]; held?: AutomationApproval[]; batchChats?: ReadonlySet<string> } = {}) => {
    const agents = { fleet: shallowRef(fleet), lanes: shallowRef(laneGroups(fleet)), heldWakes: shallowRef(over.held ?? []) };
    const sharedAccess = ref(true);
    const scope = effects.run(() => useBoardScope({ agents, runs: shallowRef(over.runs ?? []), ...(over.batchChats === undefined ? {} : { batchChats: shallowRef(over.batchChats) }), roles: shallowRef([]), me: ref(ME), sharedAccess }))!;
    return { agents, sharedAccess, scope };
};

beforeEach(() => {
    localStorage.clear();
    resetSandboxScope();
    effects = effectScope();
});
afterEach(() => effects.stop());

it(`keeps a project's or a person's conversations, and an unsent draft everywhere but under a colleague's chip`, () => {
    const kept = (over: { project?: string; owner?: string }) => idsOf(scopeFleet([inShop, elsewhere, draft], { project: undefined, owner: undefined, me: ME, roles: [], ...over }));
    expect([kept({}), kept({ project: `shop` }), kept({ owner: ME }), kept({ owner: ADA }), kept({ project: `api`, owner: ADA })]).toEqual([
        [`shop`, `api`, `draft`],
        [`shop`, `draft`],
        [`api`, `draft`],
        [`shop`],
        [],
    ]);
});

it(`hands the store's own lanes back while nothing narrows the board`, () => {
    const { agents, scope } = scopeOf([inShop, elsewhere]);
    expect(scope.boardLanes.value).toBe(agents.lanes.value);
    expect([scope.projectHidden.value, scope.attentionElsewhere.value]).toEqual([0, 0]);
});

it(`leaves the chat a list's batches run in to that list's card, unless it asks something itself`, () => {
    const batch = fleetAgent(`batch`, { status: `running` });
    const asks = fleetAgent(`asks`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } });
    const { scope } = scopeOf([batch, asks, fleetAgent(`other`, { status: `running` })], { batchChats: new Set([`batch`, `asks`]) });
    expect([idsOf(scope.boardLanes.value.active), idsOf(scope.boardLanes.value.attention)]).toEqual([[`other`], [`asks`]]);
});

// A run's steps live in its row whatever hides the row, and a hidden family counts once, as the board would draw it.
it(`narrows by the project's evidence and says what it hid in rows, the archive staying the sandbox's`, () => {
    const lead = fleetAgent(`lead`, { startIn: `docs`, status: `awaiting` });
    const runs = [run(`r1`), run(`r2`), run(`old`, { archivedAt: 5 })];
    const { scope } = scopeOf([inShop, elsewhere, step(`s1`, `r1`, `shop`), step(`s2`, `r2`, `api`), lead, childAgent(`c1`, `lead`, { startIn: `docs` })], {
        runs,
        held: [wake(`w1`, `shop`), wake(`w2`)],
    });
    projectScope.value = `shop`;
    expect(idsOf(scope.scopedHeld.value)).toEqual([`w1`]);
    expect(scope.boardRunRows.value.map((row) => row.runId)).toEqual([`r1`]);
    expect(scope.archivedRunRows.value.map((row) => row.runId)).toEqual([`old`]);
    expect(scope.boardLanes.value).toEqual({ attention: [], active: [], finished: [inShop] });
    // `api`, `lead` with its child, `r2` with its step, and `w2`; of them `lead` and `w2` need the reader.
    expect([scope.projectHidden.value, scope.attentionElsewhere.value]).toEqual([4, 2]);
});

it(`filters by the owner a segment names, and to everyone once access stops being shared`, () => {
    const { scope, sharedAccess } = scopeOf([inShop, elsewhere]);
    expect(scope.ownerOptions.value.map((option) => option.value)).toEqual([`everyone`, ME, ADA]);
    scope.ownerScope.value = ADA;
    expect(scope.boardLanes.value.finished).toEqual([inShop]);
    sharedAccess.value = false;
    expect(scope.ownerScope.value).toBe(`everyone`);
    expect(scope.boardLanes.value.finished).toContain(elsewhere);
    scope.ownerScope.value = `everyone`;
    expect(ownerFilter.value).toBeUndefined();
});
