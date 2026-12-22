import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { claudeStoreOf } from "../../sessions/session-store.js";
import { createCredentialGrants } from "../../secrets/credential-grants.js";
import { ACCOUNTS_ALL, REACH_ALL } from "../../secrets/credential-reach.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { conversationAfter } from "../../conversations/registry/agents-store.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { brokerSliceFake } from "../../capabilities/broker/broker-slice.testing.js";
import { testTurnMounts } from "../tools/turn-mounts.testing.js";
import { workspaceSetup } from "../../workspace/layout/workspace-setup.js";
import { declareAdoptedChecks } from "../../rules/repo-checks.testing.js";
import type { AgentRequest } from "../providers/agent-request.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import type { TurnContext } from "../providers/adapter.js";
import { planTurn } from "../run/turn/turn-plan.js";
import { budgetOn } from "../run/turn/turn-plan.testing.js";
import { composeWirePrompt, sharedTreeNote, WORKTREE_NOTE_TITLE } from "./turn-preamble.js";
import { WORKSPACE_MAP_NOTE_HEADER } from "@intentic/agent-context/workspace-map";
import { withHoldouts } from "../run/decide/experiments.testing.js";
import { RUNTIME_ADAPTERS } from "../../runtimes/runtime-table.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import { translatorGatewayFake } from "../providers/translator-gateway.testing.js";
import { LANDING_CHECKS_NOTE_TITLE, preambleNotes, stripTurnPreamble } from "../../sessions/vocabulary/prompt-envelope.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

// Pins the four turn-plan gates around the workspace map (the generator itself has its own suite): off must mean off,
// sent once per conversation, honoured on every runtime, and built against the run's actual tree, not the shared
// checkout.

jest.doMock("../providers/harness-credentials.js", () => ({
    resolveHarnessCredentials: async () => ({ ok: true, credentials: { oauthToken: "***", account: "acc-1" } }),
}));

// A project with enough shape to be worth a map: three areas, one of them describing itself.
const projectAt = async (prefix: string, marker: string): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), prefix));
    await writeFile(join(root, "package.json"), `{"name":"app"}`);
    for (const [area, description] of [
        ["billing", `The ${marker} billing area`],
        ["mailer", `The ${marker} mailer area`],
        ["docs", ""],
    ] as const) {
        await mkdir(join(root, area), { recursive: true });
        await writeFile(join(root, area, "index.ts"), "");
        if (description !== "") {
            await writeFile(join(root, area, "package.json"), JSON.stringify({ name: area, description }));
        }
    }
    return root;
};

// The model's message comes from CONTEXT.base.spec.prompt, not the turn's; attachments are already folded in by then.
const contextIn = (root: string, localCwd = root, prompt = "do the thing"): TurnContext => ({
    base: { execution: unstubbed("execution", {}), spec: { prompt, cwd: root }, policy: {}, tools: {}, hooks: { cards }, signal: new AbortController().signal },
    attachmentPaths: [],
    localCwd,
    effectiveCwd: localCwd,
    cliEnv: {},
    steering: undefined,
});

const servicesIn = (root: string, settings: Partial<Record<string, unknown>>, overrides: Partial<Services> = {}): Services =>
    unstubbed<Services>("services", {
        // Off, as a fresh sandbox has it: every turn plans as it would without a shield.
        privacyShield: privacySliceFake().privacyShield,
        guardrails: guardrailsAt({ posture: "secure" }),
        translatorGateway: translatorGatewayFake(),
        tools: [],
        // The real table: which arm a (provider, harness) pair reaches is part of what a plan is.
        adapters: RUNTIME_ADAPTERS,
        resources: budgetOn(),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        processes: unstubbed<Services["processes"]>("processes", { running: () => false }),
        dependencies: unstubbed<Services["dependencies"]>("dependencies", {
            status: () => workspaceSetup(root, unstubbed<Services["processes"]>("processes", { running: () => false })),
            issueAt: async () => undefined,
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        // Empty on purpose: planTurn reads the policy every turn whether or not a gate exists.
        credentialGates: unstubbed<Services["credentialGates"]>("credentialGates", { list: async () => [] }),
        credentialGrants: createCredentialGrants(),
        credentialReach: async () => REACH_ALL,
        accountReach: async () => ACCOUNTS_ALL,
        toolCeiling: async () => undefined,
        // No access profiles: no role is held to anything of its own.
        accessProfiles: unstubbed<Services["accessProfiles"]>("accessProfiles", { list: async () => [] }),
        // Where planning records what the turn reaches (turn-standing.ts), for the needs door to read.
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        conversations: memoryFleet().conversations,
        // No conversation-level grants: what a conversation nobody has widened reads.
        conversationGrants: unstubbed<Services["conversationGrants"]>("conversationGrants", { of: async () => undefined }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            // Night hours off: whether the suite runs inside the owner's night must not decide what a prompt says.
            get: async () => SandboxSettingsSchema.parse({ nightHours: { daily: false }, ...settings }),
        }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [] }),
        // No areas: the unfenced workspace, which is what a turn an owner started carries.
        areas: unstubbed<Services["areas"]>("areas", { list: async () => [] }),
        // Where this turn's checklist is read back from; the shared store, matching the unfenced `areas` above.
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            sessionStore: (entry) => claudeStoreOf(root, testConfig.historyRoot, entry),
        }),
        perf: unstubbed<Services["perf"]>("perf", { track: (_op, _fields, run) => run() }),
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({ codex: [{ name: "sub", label: "sub" }], grok: [], kimi: [], gemini: [] }),
        }),
        openCode: unstubbed<Services["openCode"]>("openCode", { shielded: async () => true, connected: async () => false }),
        // Read once per turn and carried for the judge: every planned turn reaches it, map or no map.
        safetyPolicy: unstubbed<Services["safetyPolicy"]>("safetyPolicy", { text: async () => DEFAULT_SAFETY_POLICY }),
        // No device connected in these arms, which is what the daemon answers with none granted; a turn asks on
        // every plan, so every arm needs it.
        hostReach: async () => undefined,
        webextReach: async () => undefined,
        phoneReach: async () => undefined,
        // No other conversation changing this one's files (conversations/files-in-flight.ts): read on every turn.
        inFlight: unstubbed<Services["inFlight"]>("inFlight", { turnNote: () => undefined }),
        // Leased by every planned turn: its browsers, peers and extension cards mount here.
        ...brokerSliceFake(),
        ...testTurnMounts(),
        async *codexAgent() {},
        async *grokAgent() {},
        async *agent() {},
        ...overrides,
    });

// What the model actually reads: notes serialized by the same function dispatch uses (composeWirePrompt).
const promptOf = async (services: Services, turn: ConversationTurn, context: TurnContext): Promise<string> => {
    const plan = await planTurn(services, turn, context);
    expect(plan).toMatchObject({ ok: true });
    const request = (plan as { request: AgentRequest }).request;
    return composeWirePrompt(request.spec.notes ?? [], request.spec.prompt);
};

test("the map rides the opening message when the setting is on, and the user's words still end it", async () => {
    const marker = "shared";
    const root = await projectAt("wsmap-on-", marker);

    const prompt = await promptOf(servicesIn(root, { workspaceMap: true }), { prompt: "do the thing", conversationId: "conv-planned" }, contextIn(root));

    expect(prompt).toContain(WORKSPACE_MAP_NOTE_HEADER);
    expect(prompt).toContain(`The ${marker} billing area`);
    expect(prompt.endsWith("do the thing")).toBe(true);
});

test("an opt-in that is off adds nothing at all", async () => {
    const root = await projectAt("wsmap-off-", "shared");

    const prompt = await promptOf(servicesIn(root, { workspaceMap: false }), { prompt: "do the thing", conversationId: "conv-planned" }, contextIn(root));

    // Where its files live is every opening message's, map or no map (and the checks note, in a project that declares
    // end-of-turn checks, which this one does not); nothing of the map's own rides beside it.
    expect(prompt).toBe(composeWirePrompt([sharedTreeNote(root)], "do the thing"));
});

test("a follow-up in the same conversation is not charged for the map again", async () => {
    const root = await projectAt("wsmap-again-", "shared");
    const services = servicesIn(
        root,
        { workspaceMap: true },
        {
            // Non-zero `turns` means the conversation already carries the map in its own transcript.
            agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationAfter(3) }),
        },
    );

    // A follow-up resumes the session that heard the opening notes.
    const followup = contextIn(root, root, "and now this");
    const prompt = await promptOf(
        services,
        { prompt: "and now this", conversationId: "conv-1" },
        { ...followup, base: { ...followup.base, spec: { ...followup.base.spec, sessionId: "session-1" } } },
    );

    expect(prompt).toBe("and now this");
});

test("a native Codex turn gets the same map: it is a fact about the filesystem, not about one loop", async () => {
    const sharedMarker = "shared";
    const root = await projectAt("wsmap-codex-", sharedMarker);
    const services = servicesIn(
        root,
        { workspaceMap: true },
        {
            codexThreadExists: async () => true,
            codexModels: unstubbed<Services["codexModels"]>("codexModels", {
                models: async () => ({ models: [{ id: "gpt-5.6-codex", label: "GPT 5.6 Codex" }], default: "gpt-5.6-codex" }),
            }),
        },
    );

    const prompt = await promptOf(services, { prompt: "do the thing", agent: "codex", conversationId: "conv-planned" }, contextIn(root));

    expect(prompt).toContain(WORKSPACE_MAP_NOTE_HEADER);
    expect(prompt).toContain(`The ${sharedMarker} billing area`);
});

// root and worktree get different area descriptions here, so a map built from the wrong tree is a mismatch the
// assertions would catch, not a coincidence.
test("an isolated turn is mapped against its own tree, not the shared checkout", async () => {
    const sharedMarker = "shared";
    const branchMarker = "branch";
    const root = await projectAt("wsmap-root-", sharedMarker);
    const worktree = await projectAt("wsmap-wt-", branchMarker);

    const prompt = await promptOf(servicesIn(root, { workspaceMap: true }), { prompt: "do the thing", conversationId: "conv-planned" }, contextIn(root, worktree));

    expect(prompt).toContain(`The ${branchMarker} billing area`);
    expect(prompt).not.toContain(`The ${sharedMarker} billing area`);
});

// The fifth gate, and the only per-card one: the sandbox switch says yes and the card still says no. Its conversation
// leaves the experiment rather than joining the control group, since an arm on a conversation that was never going to
// be sent a map would read as a measured nothing.
test("a role that drops the map gets none of it, however the sandbox is set", async () => {
    const root = await projectAt("wsmap-card-", "shared");
    const lean: Role = { id: "lean", capabilities: [], briefing: { omit: ["map"] } };
    const services = servicesIn(
        root,
        { workspaceMap: true },
        {
            roles: unstubbed<Services["roles"]>("roles", { list: async () => [lean] }),
            agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        },
    );
    const turn = { prompt: "do the thing", actsAs: "lean", conversationId: "conv-lean" };

    const plan = await withHoldouts("workspaceMap=0.5", () => planTurn(services, turn, contextIn(root)));

    expect(plan).toMatchObject({ ok: true });
    const request = (plan as { request: AgentRequest }).request;
    expect(composeWirePrompt(request.spec.notes ?? [], request.spec.prompt)).toBe(composeWirePrompt([sharedTreeNote(root)], "do the thing"));
    expect(plan).not.toHaveProperty("experiments.mapArm");
});

// Round-trips through the same registry dispatch uses (sessions/vocabulary/prompt-envelope.ts INJECTED); this is what catches a note shipped
// with a header the parser doesn't know.
test("the map strips back off the stored message, and the chat is given a row for it", async () => {
    const root = await projectAt("wsmap-strip-", "shared");
    // A project running an end-of-turn check, so the checks note rides too and its header is parsed back off as well.
    const adoptedChecks = declareAdoptedChecks(root, [{ when: "turn", run: "pnpm test" }]);

    const prompt = await promptOf(servicesIn(root, { workspaceMap: true, adoptedChecks }), { prompt: "do the thing", conversationId: "conv-planned" }, contextIn(root));

    expect(stripTurnPreamble(prompt)).toBe("do the thing");
    expect(preambleNotes(prompt).map((note) => note.title)).toEqual([WORKTREE_NOTE_TITLE, "Map of this project", LANDING_CHECKS_NOTE_TITLE]);
});
