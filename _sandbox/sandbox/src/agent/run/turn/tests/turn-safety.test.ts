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
import { type TurnSafetyDeps, type TurnSafetyInput, withTurnSafety } from "../turn-safety.js";
import { createTurnGate } from "../../../../guard/turn-gate.js";
import { clearTurnTaint } from "../../../../guard/turn-taint.js";
import { deliverWake } from "../../../../seams/wake-delivery.js";
import { fakeTurns } from "../../../../seams/turn-starter.testing.js";
import { guardrailsFake } from "../../../../guardrails/guardrails.testing.js";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { OutwardAsk } from "../../../../guard/outbound-guard.js";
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

const harness = async (guardrails: Partial<Guardrails> = {}) => {
    const judged: { policy: string; program: string; ladder: SetupLadder }[] = [];
    const executions: AgentExecutionContext[] = [];
    const conversationGrants = memoryConversationGrants();
    const ownerGrants = memoryOwnerGrants();
    const warned: unknown[][] = [];
    const outwardAsks: OutwardAsk[] = [];
    const deps: TurnSafetyDeps = {
        config: unstubbed<TurnSafetyDeps["config"]>("config", { historyRoot: HISTORY_ROOT }),
        secretRegistry: Object.assign(() => { throw new Error("must not read values"); }, { names: () => [] }),
        hostGuardsInForce: Object.assign(() => { throw new Error("must not hydrate credentials"); }, { metadata: async () => [] }),
        credentialGates: unstubbed("gates", { list: async () => [] }),
        keyringLink: unstubbed("keyring", { pointer: async () => undefined }),
        conversationGrants,
        guardrails: await guardrailsFake(guardrails),
        // The shipped table, as a sandbox with no overrides reads it.
        heavyCommands: { read: async () => mergeHeavyRules() },
        judgeCommand: async (execution, request) => {
            assertAgentExecutionContext(execution);
            executions.push(execution);
            judged.push({ policy: request.policy, program: request.program, ladder: request.ladder });
            return { decision: "allow", sentence: "Fine." };
        },
        logger: unstubbed<Logger>("logger", { warn: (...args: unknown[]) => void warned.push(args) }),
        // The one outward gate: allows every action here, and records what a command guard asked it.
        outwardGate: {
            check: async (ask) => {
                outwardAsks.push(ask);
                return { allow: true };
            },
        },
        // What an enabled WhatsApp extension declares of its tool: the commands the owner's guardrail is asked about.
        outwardActions: async () => ({
            offered: [{ key: "whatsapp.message.send", extension: "intentic.whatsapp" }],
            commands: [{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }],
        }),
        ownerGrants,
        runtimeInstalls: unstubbed("runtimeInstalls", { record: async () => undefined }),
        safetyLog: unstubbed("safetyLog", { record: async () => undefined, answered: async () => undefined }),
        safetyPolicy: unstubbed("safetyPolicy", { text: async () => "# the owner's policy" }),
        workspace: unstubbed<TurnSafetyDeps["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        // A command's answer leaves nothing in these.
        secretHostGuards: unstubbed("secretHostGuards", {}),
        hostGuards: unstubbed("hostGuards", {}),
        auth: undefined,
        ownerEmail: async () => undefined,
    };
    return { deps, judged, executions, conversationGrants, ownerGrants, warned, outwardAsks };
};

test("every runtime's base carries the owner's policy, judge mode, outside wake and install rule", async () => {
    const { deps, judged, executions } = await harness({ posture: "secure" });
    const settings = SandboxSettingsSchema.parse({ roleSetups: {} });
    const base = await withTurnSafety(deps, { conversationId: "c1", outsideWake: "discord" }, baseOf(), settings);

    // Secure: the judge reads every flagged command, and an install asks first.
    expect(base.policy).toEqual({
        dependencyInstallAllowed: true,
        safetyPolicy: "# the owner's policy",
        judging: "on",
        outsideWake: "discord",
        outwardCommands: [{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }],
    });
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

test("the judge's mode and the install rule come from the owner's guardrails, never from settings.json", async () => {
    // Settings the workspace (agent-writable) still holds from before the guardrails: neither is read.
    const settings = SandboxSettingsSchema.parse({ commandJudge: "on", projectInstalls: "never" });
    const comfort = await withTurnSafety((await harness()).deps, { conversationId: "c1" }, baseOf(), settings);
    expect(comfort.policy.judging).toBe("off");
    expect(comfort.hooks.projectInstalls?.mode).toBe("automatic");
    // A use case set on its own beats the posture: Comfort, with the judge on and installs refused.
    const set = await withTurnSafety(
        (await harness({ useCases: { "sandbox.commands": "ask", "sandbox.installs": "never" } })).deps,
        { conversationId: "c1" },
        baseOf(),
        SandboxSettingsSchema.parse({ commandJudge: "off", projectInstalls: "automatic" }),
    );
    expect(set.policy.judging).toBe("on");
    expect(set.hooks.projectInstalls?.mode).toBe("never");
});

// Always carried where any is declared, rules or none: Secure queues an outward action, and so does a turn that took in
// outside content under Comfort, so no settings.json rule has to exist for the guard to ask.
test("the outward commands the enabled extensions declare ride with the turn, and the guard asks the one outward gate about each", async () => {
    const { deps, outwardAsks } = await harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    expect(base.policy.outwardCommands).toEqual([{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }]);
    const outward = base.hooks.outward;
    if (outward === undefined) {
        throw new Error("no outward hook");
    }
    const call = { provider: "whatsapp", type: "message.send", method: "COMMAND", endpoint: "49151 hi" };
    expect(await outward({ call, program: "whatsapp send 49151 hi", canWait: true, signal: new AbortController().signal })).toBeUndefined();
    expect(outwardAsks).toEqual([
        expect.objectContaining({ provider: "whatsapp", type: "message.send", conversationId: "c1", call: "whatsapp send 49151 hi", canWait: true }),
    ]);
});

test("an isolated turn's install rule says it writes to its own copy, and a role without the power is carried as such", async () => {
    const { deps } = await harness();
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

test("the install rule's grant is the conversation's kept one", async () => {
    const { deps, conversationGrants } = await harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    expect(await base.hooks.projectInstalls?.grants?.has()).toBe(false);
    await conversationGrants.allowInstalls("c1", undefined);
    expect(await base.hooks.projectInstalls?.grants?.has()).toBe(true);
});

// (2026-12-02) The session a tainted turn ran in still holds what it took in. Before, the bit died with the turn, so a turn
// that fetched a page could run `sleep 1 &`, end, and be woken clean by the job's exit, its risky three queued no more.
test("a turn that carries on a tainted turn's session without a person's own words is born with that turn's source", async () => {
    const { deps } = await harness();
    const settings = SandboxSettingsSchema.parse({});
    const conversationId = "c-carried";
    const born = async (input: TurnSafetyInput): Promise<string | undefined> => (await withTurnSafety(deps, input, baseOf(), settings)).policy.outsideWake;
    // The tainted turn as every vendor loop's gate holds it: it took in a fetched page, left a job running, and ended.
    const gate = (): ReturnType<typeof createTurnGate> => createTurnGate({ conversationId, cards, signal: new AbortController().signal });
    const tainted = gate();
    tainted.taint.mark("a fetched page");
    tainted.release();
    try {
        // The job's exit, as the watch its turn's close armed for it says it (agent/verification/watchers.ts deliver).
        const doors = fakeTurns();
        await deliverWake(doors, { conversationId, prompt: "Background job exited 0", voice: "sandbox", profile: { agent: "claude", model: "opus" } });
        const woken = doors.started[0];
        if (woken === undefined) {
            throw new Error("the wake started no turn");
        }
        expect(woken.outsideWake).toBeUndefined();
        expect(await born(woken)).toBe("a fetched page");
        // A re-run is the request it repeats, whoever spoke it; a person's own message starts clean, as it always has.
        const person = { kind: "person", email: "ada@acme.dev" } as const;
        expect(await born({ conversationId, speaker: person, resume: "limit" })).toBe("a fetched page");
        expect(await born({ conversationId, speaker: person })).toBeUndefined();
        // A wake carrying outside content of its own names that, not the session's.
        expect(await born({ ...woken, outsideWake: "discord" })).toBe("discord");
        // The person's turn ends clean, and the job's next wake is clean with it.
        gate().release();
        expect(await born(woken)).toBeUndefined();
    } finally {
        clearTurnTaint(conversationId);
    }
});

// The command gate's Always button: the line is an owner-wide grant, kept off the workspace and listed under Access, and
// it names whoever pressed it. It is never appended to the policy file the judge's text is read from.
const LINE = "Deleting build directories under /work is fine.";
const ALWAYS_OFFERED = { card: { kind: "permission", toolName: "Bash" }, keeps: { keeps: "policy-line", line: LINE } } as const;

test("a line accepted with Always on a command card is kept as an owner-wide grant, naming who accepted it", async () => {
    const { deps, ownerGrants } = await harness();
    const base = await withTurnSafety(deps, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    await base.hooks.safetyAnswered?.(ALWAYS_OFFERED, { kind: "approve", reach: "always" }, "ada@acme.dev");
    expect((await ownerGrants.read()).commandPolicy).toMatchObject([{ line: LINE, by: "ada@acme.dev" }]);
});

test("a line that could not be kept is warned about by name", async () => {
    const { deps, warned } = await harness();
    const unwritable = { ...deps, ownerGrants: { ...deps.ownerGrants, allowCommandPolicy: async () => { throw new Error("owner-grants.json could not be read"); } } };
    const base = await withTurnSafety(unwritable, { conversationId: "c1" }, baseOf(), SandboxSettingsSchema.parse({}));
    await base.hooks.safetyAnswered?.(ALWAYS_OFFERED, { kind: "approve", reach: "always" }, "ada@acme.dev");
    expect(warned).toEqual([[expect.objectContaining({ keeps: { keeps: "policy-line", line: LINE } }), "a lasting yes given on a card was not kept, so the next such call asks again"]]);
});
