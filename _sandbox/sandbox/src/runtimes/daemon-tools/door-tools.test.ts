import { WORKSPACE_ROOT } from "@intentic/constants";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import type { TurnContext } from "../../agent/providers/adapter.js";
import type { AgentRequest, ContainerCredential } from "../../agent/providers/agent-request.js";
import { testTurnMounts } from "../../agent/tools/turn-mounts.testing.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { createLogger } from "../../logger.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";
import { type DoorArm, doorServed, type DoorToolsDeps } from "./door-tools.js";
import { memoryBlocks } from "../../blocks/blocks-slice.testing.js";

/* What every adapter's turn gets from the one place that mounts it, whatever its arm decided: driven by a made-up arm. */

const ROOT = "/nowhere/door-tools";
const INPUT: RoutedAgentTurn = { prompt: "hi", conversationId: "conv-1", agent: "acme", harness: "native" };

const execution = rootExecution({ localCwd: ROOT });
afterAll(() => execution.release());

const contextOf = (over: Partial<TurnContext> = {}, policy: AgentRequest["policy"] = {}): TurnContext => ({
    base: {
        execution: execution.context,
        spec: { prompt: "hi", cwd: ROOT, conversationId: "conv-1" },
        policy,
        tools: {},
        hooks: { cards: parkedCards(memoryFleet().conversations) },
        signal: new AbortController().signal,
    },
    attachmentPaths: [],
    localCwd: ROOT,
    effectiveCwd: ROOT,
    cliEnv: {},
    steering: undefined,
    settings: SandboxSettingsSchema.parse({}),
    ...over,
});

const servicesWith = (over: Partial<DoorToolsDeps> = {}) => {
    const mounts = testTurnMounts();
    const services = unstubbed<DoorToolsDeps>("services", {
        tools: [],
        config: testConfig,
        ...mounts,
        capabilities: unstubbed("capabilities", { list: async () => [] }),
        workspace: unstubbed("workspace", { root: ROOT }),
        conversations: unstubbed("conversations", { holdings: memoryFleet().conversations.holdings }),
        usage: unstubbed("usage", {}),
        dependencies: unstubbed("dependencies", {}),
        agents: unstubbed("agents", { entry: () => undefined }),
        blocks: memoryBlocks(),
        logger: createLogger(testConfig),
        ...over,
    });
    // What the conversation's turns reach at the door now: empty once every lease of it is back.
    const reached = (): string[] => [...mounts.turnMounts.mountedIn("conv-1").keys()];
    return { services, reached };
};

const armed = (over: Partial<DoorArm<ContainerCredential>> = {}) =>
    doorServed<DoorToolsDeps, ContainerCredential>(async (_services, _input, context) => ({
        ok: true,
        async *loop() {
            yield { kind: "done" };
        },
        request: { ...context.base, spec: { ...context.base.spec, model: "acme-1" }, credential: { kind: "container" } },
        account: "acct-1",
        ...over,
    }));

test("the turn runs on the arm's request with the daemon's servers, its relay, its secrets, its steering and its files on it", async () => {
    const { services, reached } = servicesWith();
    const steering = new SteeringQueue();
    const plan = await armed()(services, INPUT, contextOf({ steering, attachmentPaths: [`${WORKSPACE_ROOT}/a.txt`] }), []);
    if (!plan.ok) {
        throw new Error(plan.message);
    }
    const { tools, hooks, spec } = plan.request;
    expect(plan.account).toBe("acct-1");
    expect(spec).toMatchObject({ model: "acme-1", steering, attachments: [`${WORKSPACE_ROOT}/a.txt`] });
    expect(tools.remote?.map((tool) => tool.name)).toEqual(expect.arrayContaining(["ui", "subagents", "deps"]));
    // The daemon's own only: a browser's results are the loop's to seal where its hooks see them.
    expect(tools.sealedAtDoor).toContain("ui");
    expect(tools.sealedAtDoor).not.toContain("browser");
    // An ACP agent's terminal and Muse's turn were planned with none, so a stored secret ran there unresolved and unmasked.
    expect(tools.secrets).toBeDefined();
    expect(hooks).toMatchObject({ relay: { attach: expect.any(Function) }, tell: expect.any(Function) });
    expect(reached()).toContain("ui");
    for await (const _frame of plan.run(spec)) {
        // drained for its end
    }
    expect(reached()).toEqual([]);
});

test("a plan dropped before it ran gives its tools back", async () => {
    const { services, reached } = servicesWith();
    const plan = await armed()(services, INPUT, contextOf(), []);
    expect(reached()).not.toEqual([]);
    if (plan.ok) {
        plan.release?.();
    }
    expect(reached()).toEqual([]);
});

test("a server that cannot be built fails the turn with nothing left leased", async () => {
    // The computers' facts are read as the `audio` server is built.
    const { services, reached } = servicesWith({
        hostHub: unstubbed("hostHub", {
            state: () => {
                throw new Error("the hub is gone");
            },
        }),
    });
    const laptop = { id: "laptop", kind: "device", config: {} } as const;
    await expect(armed()(services, INPUT, contextOf(), [laptop as never])).rejects.toThrow("the hub is gone");
    expect(reached()).toEqual([]);
});

test("a refused turn and a sealed request lease nothing, and a sealed one runs on the arm's request alone", async () => {
    const lease = jest.fn(() => {
        throw new Error("something was leased");
    });
    const { services } = servicesWith({ turnMounts: unstubbed("turnMounts", { lease }) });
    const refusal = { ok: false as const, message: "No account." };
    expect(await doorServed<DoorToolsDeps, ContainerCredential>(async () => refusal)(services, INPUT, contextOf(), [])).toEqual(refusal);
    const plan = await armed()(services, INPUT, contextOf({}, { sealed: true }), []);
    expect(plan).toMatchObject({ ok: true, request: { tools: {}, spec: { model: "acme-1" } } });
    expect(lease).not.toHaveBeenCalled();
});

test("what a runtime's client needs of its mounts reaches them: the gate's server, and the long servers in its own process", async () => {
    const { services } = servicesWith();
    const plan = await armed({ mounts: { gate: true, clientCeilingMs: 60_000 } })(services, INPUT, contextOf(), []);
    if (!plan.ok) {
        throw new Error(plan.message);
    }
    const { remote, inProcess } = plan.request.tools;
    expect(inProcess?.map((server) => server.name)).toEqual(expect.arrayContaining(["ui", "gate"]));
    expect(remote?.map((tool) => tool.name)).toContain("watch");
    plan.release?.();
});
