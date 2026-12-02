import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { SetupLadder } from "@intentic/sandbox-contract/models/model-setups";
import { mergeHeavyRules } from "@intentic/constants/heavy-rules";
import { unstubbed } from "@intentic/testing";
import type { Logger } from "pino";
import { parkedCards } from "../../../../conversations/actor/parked-cards.js";
import type { TurnPlacement } from "../../../../conversations/worktrees/isolation.js";
import { memoryConversationGrants } from "../../../../roles/conversation-grants.js";
import { memoryOwnerGrants } from "../../../../roles/owner-grants.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { TurnBase } from "../../../providers/agent-request.js";
import { type TurnSafetyDeps, withTurnSafety } from "../turn-safety.js";
import { assertAgentExecutionContext, type AgentExecutionContext } from "../../../../workload/agent-execution.js";
import { rootExecutionService } from "../../../../workload/agent-execution.testing.js";

// One place sets what every runtime's command gate is built with, so a Codex or Cursor turn is judged by the owner's
// policy, setting and grants exactly as a Claude Code turn is: these pin that the planner puts them on the base every
// runtime's plan starts from.

const cards = parkedCards(memoryFleet().conversations);

const executionService = rootExecutionService();
const admission = await executionService.admit();
const releases: (() => void)[] = [];
afterEach(() => { for (const release of releases.splice(0)) { release(); } });
afterAll(() => executionService.close(admission));

const baseOf = (over: { readonly isolation?: TurnPlacement; readonly canInstall?: boolean } = {}): TurnBase => {
    const lease = executionService.acquire(admission, { localCwd: WORKSPACE_ROOT, ...(over.isolation === undefined ? {} : { isolation: over.isolation }) });
    releases.push(lease.release);
    return {
        execution: lease.context,
        spec: { prompt: "p", cwd: WORKSPACE_ROOT, ...(over.isolation === undefined ? {} : { isolation: over.isolation }) },
        policy: { dependencyInstallAllowed: over.canInstall ?? true },
        tools: {},
        hooks: { cards },
        signal: new AbortController().signal,
    };
};

const harness = () => {
    const judged: { policy: string; program: string; ladder: SetupLadder }[] = [];
    const executions: AgentExecutionContext[] = [];
    const conversationGrants = memoryConversationGrants();
    const ownerGrants = memoryOwnerGrants();
    const warned: unknown[][] = [];
    const deps: TurnSafetyDeps = {
        config: unstubbed<TurnSafetyDeps["config"]>("config", { historyRoot: HISTORY_ROOT }),
        secretRegistry: Object.assign(() => { throw new Error("must not read values"); }, { names: () => [] }),
        hostGuardsInForce: Object.assign(() => { throw new Error("must not hydrate credentials"); }, { metadata: async () => [] }),
        credentialGates: unstubbed("gates", { list: async () => [] }),
        keyringLink: unstubbed("keyring", { pointer: async () => undefined }),
        conversationGrants,
        // The shipped table, as a sandbox with no overrides reads it.
        heavyCommands: { read: async () => mergeHeavyRules() },
        judgeCommand: async (execution, request) => {
            assertAgentExecutionContext(execution);
            executions.push(execution);
            judged.push({ policy: request.policy, program: request.program, ladder: request.ladder });
            return { decision: "allow", sentence: "Fine." };
        },
        logger: unstubbed<Logger>("logger", { warn: (...args: unknown[]) => void warned.push(args) }),
        // What an enabled WhatsApp extension declares of its tool: the commands the owner's action rules are read against.
        outwardActions: async () => ({
            offered: [{ key: "whatsapp.message.send", extension: "intentic.whatsapp" }],
            commands: [{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }],
        }),
        ownerGrants,
        runtimeInstalls: unstubbed("runtimeInstalls", { record: async () => undefined }),
        safetyLog: unstubbed("safetyLog", { record: async () => undefined, answered: async () => undefined }),
        safetyPolicy: unstubbed("safetyPolicy", { text: async () => "# the owner's policy" }),
        workspace: unstubbed<TurnSafetyDeps["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
    };
    return { deps, judged, executions, conversationGrants, ownerGrants, warned };
};

test("every runtime's base carries the owner's policy, judge mode, outside wake and install rule", async () => {
    const { deps, judged, executions } = harness();
    const settings = SandboxSettingsSchema.parse({ commandJudge: "watch", projectInstalls: "ask", roleSetups: {} });
    const base = await withTurnSafety(deps, { conversationId: "c1", outsideWake: "discord" }, baseOf(), settings);

    expect(base.policy).toEqual({ dependencyInstallAllowed: true, safetyPolicy: "# the owner's policy", judging: "watch", outsideWake: "discord" });
    expect(base.hooks.projectInstalls).toMatchObject({ placement: { kind: "shared" }, root: "/work", mode: "ask", canInstall: true });
    await base.hooks.judge?.("rm -rf /", { consequences: [], unattended: false, language: "bash" }, new AbortController().signal);
    // Nobody placed the judge on a setup, so it has no models: the snapshot says so rather than borrowing another job's.
    expect(judged).toEqual([{ policy: "# the owner's policy", program: "rm -rf /", ladder: { kind: "pins", pins: [] } }]);
    const metadata = await base.hooks.judge?.secretFacts?.("echo " + "{{" + "secret:EXAMPLE_FIXTURE}}", base.signal);
    expect(metadata?.join("\n")).toContain('Secret "EXAMPLE_FIXTURE": {"exists":false,');
    expect(executions).toEqual([base.execution]);
    expect(executions[0]).toBe(base.execution);
    expect(await base.tools.heavyCommands?.()).toMatchObject({ queue: true });
});

test("the owner's action rules ride with the outward commands the enabled extensions declare, which they are read against", async () => {
    const { deps } = harness();
    const settings = SandboxSettingsSchema.parse({ actionRules: { "whatsapp.message.send": "hold" } });
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), settings);
    expect(base.policy.actionRules).toEqual({ "whatsapp.message.send": "hold" });
    expect(base.policy.outwardCommands).toEqual([{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }]);
});

test("an isolated turn's install rule says it writes to its own copy, and a role without the power is carried as such", async () => {
    const { deps } = harness();
    const isolation: TurnPlacement = {
        plan: {
            worktree: `${HISTORY_ROOT}/worktrees/c1`,
            root: WORKSPACE_ROOT,
            mirrors: [],
            overlays: `${HISTORY_ROOT}/overlays/c1`,
            fence: undefined,
        },
        anchor: {
            pid: 1,
            cwd: WORKSPACE_ROOT,
            plan: {
                worktree: `${HISTORY_ROOT}/worktrees/c1`,
                root: WORKSPACE_ROOT,
                mirrors: [],
                overlays: `${HISTORY_ROOT}/overlays/c1`,
                fence: undefined,
            },
            dispose: () => undefined,
        },
    };
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf({ isolation, canInstall: false }), SandboxSettingsSchema.parse({}));
    expect(base.hooks.projectInstalls?.placement.kind).toBe("private");
    expect(base.hooks.projectInstalls?.canInstall).toBe(false);
    expect(base.hooks.projectInstalls?.mode).toBe("automatic");
});

test("the install rule's grant is the conversation's kept one, and a turn with no conversation holds none", async () => {
    const { deps, conversationGrants } = harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    expect(await base.hooks.projectInstalls?.grants?.has()).toBe(false);
    await base.hooks.projectInstalls?.grants?.add();
    expect(await conversationGrants.installsAllowed("c1")).toBe(true);
    const unowned = await withTurnSafety(deps, {}, baseOf(), SandboxSettingsSchema.parse({}));
    expect(unowned.hooks.projectInstalls?.grants).toBeUndefined();
});

// The command gate's Always button: the line is an owner-wide grant, kept off the workspace and listed under Access, and
// it names whoever pressed it. It is never appended to the policy file the judge's text is read from.
test("a line accepted with Always on a command card is kept as an owner-wide grant, naming who accepted it", async () => {
    const { deps, ownerGrants } = harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    await base.hooks.rememberSafety?.("Deleting build directories under /work is fine.", "ada@acme.dev");
    expect((await ownerGrants.read()).commandPolicy).toMatchObject([{ line: "Deleting build directories under /work is fine.", by: "ada@acme.dev" }]);
});

test("a line that could not be kept is warned about by name, and the grant store's failure reaches whoever called", async () => {
    const { deps, warned } = harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    base.hooks.rememberSafetyFailed?.("Deleting build directories under /work is fine.", "owner-grants.json could not be read");
    expect(warned).toEqual([
        [
            { line: "Deleting build directories under /work is fine.", reason: "owner-grants.json could not be read" },
            "owner grants: a line allowed with Always on a command card was not kept, so the judge will ask again",
        ],
    ]);
});
