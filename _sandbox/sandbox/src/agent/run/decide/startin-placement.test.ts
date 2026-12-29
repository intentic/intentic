import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { REACH_ALL } from "../../../secrets/credential-reach.js";
import { createAgentExecutionService, type AgentExecutionContext } from "../../../workload/agent-execution.js";
import { sandboxLayout } from "../../../conversations/worktrees/turn-sandbox.js";
import type { IsolationPlan, TurnPlacement } from "../../../conversations/worktrees/isolation.js";
import { conversationAfter } from "../../../conversations/registry/agents-store.testing.js";
import { armPlan, type TurnContext } from "../../providers/adapter.js";
import type { AgentRequest, ContainerCredential } from "../../providers/agent-request.js";
import { opt } from "../../../opt.js";
import { base, context as planContext, turn } from "../turn/turn-plan.testing.js";
import { decideTurn } from "./turn-decision.js";
import type { AdmittedTurnFacts } from "./turn-facts.js";

// Regression: a project role's workspace.startIn caused every turn to be refused with "Agent request placement
// does not match its admitted execution context." because honoured.ts set spec.cwd to <root>/<startIn> while
// assertAgentExecution demanded exact cwd equality with the admitted view root. The fix accepts cwd inside the view.

const ROOT = "/nowhere/turn-plan";
const PROJECT = "my-project-16chr";

const projectRole: Role = {
    id: `project-${PROJECT}`,
    label: PROJECT,
    capabilities: [],
    workspace: { startIn: PROJECT },
    context: { repos: [PROJECT] },
};

const FACTS: AdmittedTurnFacts = {
    root: ROOT,
    entry: undefined,
    settings: SandboxSettingsSchema.parse({}),
    repoChecks: [],
    declared: undefined,
    installed: [],
    setup: [],
    roles: [projectRole],
    profiles: [],
    harness: {},
    skillCatalog: undefined,
    contextNote: undefined,
    gates: [],
    releases: new Set(),
    reach: REACH_ALL,
    accessReach: REACH_ALL,
    ceiling: undefined,
    accessCeiling: undefined,
    rolePrompt: undefined,
    memoryNote: undefined,
    mapNote: undefined,
    landingChecksNote: undefined,
    sessionStore: `${ROOT}/sessions`,
    copies: { history: "/nowhere/history", auth: "/nowhere/auth" },
};

const issuer = createAgentExecutionService(async () => ({ agentDomain: "root" }));

const placed = async (isolated: boolean): Promise<{ context: TurnContext; execution: AgentExecutionContext }> => {
    const admission = await issuer.admit();
    const localCwd = isolated ? "/nowhere/worktrees/conv-1" : ROOT;
    const plan: IsolationPlan = { root: ROOT, worktree: localCwd, mirrors: [], overlays: `${ROOT}/overlays`, fence: undefined };
    const isolation: TurnPlacement | undefined = isolated ? { plan } : undefined;
    const execution = issuer.acquire(admission, { localCwd, ...opt("isolation", isolation) }).context;
    const context: TurnContext = {
        ...planContext,
        base: { ...base, execution, spec: { prompt: "do the thing", cwd: execution.cwd, ...opt("isolation", isolation) } },
        localCwd,
        effectiveCwd: execution.cwd,
    };
    return { context, execution };
};

const runArm = async (input: ReturnType<typeof turn>, facts: AdmittedTurnFacts, isolated = false): Promise<{ cwd: string; group: string; ran: boolean }> => {
    const { context, execution } = await placed(isolated);
    const decision = decideTurn(facts, input, context);
    if (!decision.ok) { throw new Error(`decision refused: ${decision.message}`); }
    let ran = false;
    const done: AgentEvent = { kind: "done" };
    const request: AgentRequest<ContainerCredential> = { ...decision.context.base, credential: { kind: "container" } };
    const plan = armPlan(async function* () { ran = true; yield done; }, request);
    for await (const _ of plan.run(plan.request.spec)) { /* drain */ }
    return { cwd: plan.request.spec.cwd, group: execution.cwd, ran };
};

// 2026-12-29: the turn ran in the start folder while its role's folders were read from the root, so `../finance` passed.
test.each([[false], [true]])("a role kept to its folder is judged from where its turn starts (own checkout: %s)", async (isolated) => {
    const { context, execution } = await placed(isolated);
    const kept = { ...FACTS, profiles: [{ id: "a", label: "A", roles: [projectRole.id], areas: [`${PROJECT}/`] }] };
    const decision = decideTurn(kept, turn({ agent: "codex", actsAs: projectRole.id }), context);

    expect(decision.ok && decision.context.base.policy.roleScope).toEqual({
        cwd: execution.cwd,
        root: ROOT,
        start: `${execution.cwd}/${PROJECT}`,
        fence: [PROJECT],
        sandbox: true,
        ...opt("checkout", context.base.spec.isolation?.plan),
        copies: { ...FACTS.copies, handed: [] },
    });
});

// Where else the machine holds the workspace, and what of it is this turn's own (roles/workspace-copies.ts).
test("a role kept to its folder is told the conversation it is in and the folders its sandbox hands it files in", async () => {
    const { context } = await placed(true);
    const { isolation } = context.base.spec;
    const sandbox = sandboxLayout("/nowhere/history/overlays/conv-1/sandbox-0f");
    const anchor = { pid: 1, cwd: ROOT, plan: isolation!.plan, sandbox, dispose: () => undefined };
    const inSandbox: TurnContext = {
        ...context,
        base: { ...context.base, spec: { ...context.base.spec, conversationId: "conv-1", isolation: { ...isolation!, anchor } } },
    };
    const kept = { ...FACTS, profiles: [{ id: "a", label: "A", roles: [projectRole.id], areas: [`${PROJECT}/`] }] };
    const decision = decideTurn(kept, turn({ agent: "codex", actsAs: projectRole.id }), inSandbox);

    expect(decision.ok && decision.context.base.policy.roleScope?.copies).toEqual({
        history: "/nowhere/history",
        auth: "/nowhere/auth",
        conversationId: "conv-1",
        handed: [sandbox.tmp, "/nowhere/history/overlays/conv-1/sandbox-0f/logs"],
    });
});

const LATCHED = conversationAfter(3, { identity: { startIn: PROJECT } });

test.each([
    ["a project role on Codex", { agent: "codex", actsAs: projectRole.id }, {}, false],
    ["a project role on Claude", { agent: "claude", actsAs: projectRole.id }, {}, false],
    ["a project role in the conversation's own worktree", { agent: "codex", actsAs: projectRole.id }, {}, true],
    ["a role since deleted, on the start folder its conversation latched", { agent: "codex", actsAs: projectRole.id, conversationId: LATCHED.id }, { roles: [], entry: LATCHED }, false],
    ["no role any more, on the start folder its conversation latched", { agent: "codex", conversationId: LATCHED.id }, { entry: LATCHED }, false],
] as const)("%s runs in the project's folder of its admitted view", async (_case, input, facts, isolated) => {
    const { cwd, group, ran } = await runArm(turn(input), { ...FACTS, ...facts }, isolated);
    expect(ran).toBe(true);
    expect(cwd).toBe(`${group}/${PROJECT}`);
});
