import { openCodeMounts } from "../../../../runtimes/opencode/opencode-mcp.js";
import { tmpdir } from "node:os";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../../composition.js";
import { unstubbed } from "@intentic/testing";
import { conversationAfter } from "../../../../conversations/registry/agents-store.testing.js";
import { testConfig } from "../../../../env.config.testing.js";
import { FIRST_RECHECK_MS } from "../../../providers/claude/claude-seat-check.js";
import { BACK_ON, memorySeats, scriptedSeatCheck, STILL_OFF } from "../../../providers/claude/claude-seat-check.testing.js";
import { UNATTENDED_ACCOUNTS_TITLE } from "../../../../roles/roles.js";
import type { AgentRequest, TurnPolicy, TurnSpec } from "../../../providers/agent-request.js";
import { composeWirePrompt, ownCheckoutNote, sharedTreeNote } from "../../../prompt/turn-preamble.js";
import type { TurnContext } from "../../../providers/adapter.js";
import { experimentArm } from "@intentic/agent-context/experiments";
import { ruleCommandIn } from "../../harness/harness-hooks.js";
import { RECORD_READ_ROOTS } from "../../../../execution/js-runtime.js";
import { planTurn } from "../turn-plan.js";
import { type ChildSupervisor, supervisorFor } from "../../../subagents/children.js";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { type LiveRun, RUNS } from "../../../../conversations/actor/conversation-holdings.js";
import { opt } from "../../../../opt.js";
import { base, budgetOn, codexServices, context, harnessServices, memoryReading, ROOT, servicesWith, turn, wire } from "../turn-plan.testing.js";
import * as harnessCredentialsOriginal from "../../../providers/harness-credentials.js";
import { LANDING_CHECKS_NOTE_HEADER, WORKTREE_NOTE_HEADER } from "../../../../sessions/vocabulary/prompt-envelope.js";

// What a turn is allowed to run on, and what it's handed once it may; session-resume rules live with the route instead
// (app.integration.test.ts). A refusal is a value (`ok: false` + code), assertable without a stream.

// Takes the arguments through, since which account an arm asks for is itself under test below. Only the second one is
// asserted: an adapter may lay its own seams over the deps it is handed (the Claude Code loop's stall guard does).
const credentials = jest.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>();
// Only the resolution is faked. The rest of the module stands, because the pre-dispatch context check reads its
// model-resolution rule (routedModel) and a mock that replaced the whole module left that undefined.
jest.doMock("../../../providers/harness-credentials.js", async () => ({
    ...harnessCredentialsOriginal,
    resolveHarnessCredentials: (...args: unknown[]) => credentials(...args),
}));
const browserServers = jest.fn();
jest.doMock("../../../../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

/* NOTHING HERE TOUCHES THE DISK, which is what keeps this suite under the unit budget: the shared fixture's ROOT is a path that does not exist. */

beforeEach(() => {
    credentials.mockReset();
    credentials.mockResolvedValue({ ok: true, credentials: { oauthToken: "sk-oauth", account: "acc-1" } });
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

// the gates: each refuses for an ordinary state of a sandbox, and says which one

const GIB = 1024 ** 3;

// A warning the next press cannot get past is a wall: the send after the hold has to run.
test("a short box holds a person's first turn with its reading, and runs the one after", async () => {
    const services = harnessServices({
        // 15.5 GiB resident against 16: short, whatever the 7 GiB parked in swap (which the cap does not bound).
        resources: budgetOn(memoryReading(16, 15.5, 7)),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });
    const asAda = { ...turn(), actor: "ada@example.com" };

    const held = await planTurn(services, asAda, context);
    expect(held).toMatchObject({
        ok: false,
        code: "sandbox-memory-low",
        memory: { limitBytes: 16 * GIB, residentBytes: 15.5 * GIB, swapBytes: 7 * GIB },
    });

    expect((await planTurn(services, asAda, context)).ok).toBe(true);
});

// Read off the turn itself: the request the plan is built from does not carry `unattended` yet at this point.
test("a background turn is held to the stricter reserve, and turned away once it waited out its deadline", async () => {
    const services = harnessServices({
        resources: budgetOn(memoryReading(10, 8.5), { waitDeadlineMs: 30 }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const background = await planTurn(services, turn({ unattended: true, conversationId: "ci-fix-intentic-1" }), context);
    expect(background).toMatchObject({ ok: false, code: "sandbox-memory-low" });
    expect((background as { message: string }).message).toBe(
        "Sandbox memory is low: 8.5 GiB of 10.0 GiB used. This background work waited 1 minute for room and did not start: work people send gets the room first.",
    );

    expect((await planTurn(services, turn(), context)).ok).toBe(true);
});

// The door parks work nobody waits on instead of refusing it on the first short reading, and runs it once room comes.
test("a background turn on a short box waits at the door and runs when memory frees up", async () => {
    let used = 8.5;
    const services = harnessServices({
        resources: budgetOn(() => memoryReading(10, used), { waitDeadlineMs: 5_000 }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });
    const planned = planTurn(services, turn({ unattended: true, conversationId: "ci-fix-intentic-2" }), context);
    await new Promise((resolve) => setTimeout(resolve, 30));
    used = 6;
    expect((await planned).ok).toBe(true);
});

test("Codex with neither a translator subscription nor an api key names which of the two is missing", async () => {
    const noImage = await planTurn(servicesWith({ codexThreadExists: async () => true }), turn({ agent: "codex" }), context);
    expect(noImage).toMatchObject({ ok: false, code: "subscription-required" });
    // A sandbox with no translator at all can't be fixed by connecting anything, so it must not say "connect".
    expect((noImage as { message: string }).message).toMatch(/translator/i);

    const unconnected = servicesWith({
        codexThreadExists: async () => true,
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
    });
    const plan = await planTurn(unconnected, turn({ agent: "codex" }), context);
    expect(plan).toMatchObject({ ok: false, code: "subscription-required" });
    expect((plan as { message: string }).message).toMatch(/ChatGPT|subscription/i);
});

test("Grok with no xAI sign-in is refused before a turn spawns", async () => {
    const services = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", { shielded: async () => true, connected: async () => false }),
    });

    const plan = await planTurn(services, turn({ agent: "grok" }), context);

    expect(plan.ok).toBe(false);
    expect((plan as { message: string }).message).toMatch(/Grok/i);
});

test("an ACP provider whose capability is gone is refused by name", async () => {
    const services = servicesWith({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [{ kind: "agent", id: "other-agent", config: { command: "other-agent" } }],
        }),
    });

    const plan = await planTurn(services, turn({ agent: "gemini-cli" }), context);

    expect(plan.ok).toBe(false);
    expect((plan as { message: string }).message).toContain(`Unknown agent provider "gemini-cli"`);
});

// Refused by the context check (context-budget.ts), the one gate that reads the composed prompt rather than what's
// connected; the credential resolver is mocked to succeed here.
test("a local model whose served window cannot hold the loop is refused before anything is sent", async () => {
    const tiny = {
        id: "tiny",
        kind: "localmodel" as const,
        config: { model: "meta-llama/x/Llama-3.2-3B-Instruct-Q4_K_M.gguf", context: "32768" as const },
    };
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [tiny], get: async () => tiny }),
        endpointModels: {
            models: async () => ({ models: [{ id: "llama-3.2-3b", label: "Llama 3.2 3B", contextWindow: 16_384 }], default: "llama-3.2-3b" }),
            voices: async () => [],
            forget: async () => {},
        },
    });

    const plan = await planTurn(services, turn({ agent: "endpoint/tiny", model: "llama-3.2-3b" }), context);

    expect(plan).toMatchObject({ ok: false, code: "context-window-too-small" });
    expect((plan as { message: string }).message).toContain("16,384 tokens");
});

// Refused at the door like the window check, before anything reads the prompt: an agent turn is tool calls, and a server
// that cannot make them drops the tools and answers with words that do nothing.
test("a model whose server cannot call tools is refused before anything is sent, and says where it still helps", async () => {
    const gemma = { id: "gemma", kind: "endpoint" as const, config: { baseUrl: "http://127.0.0.1:8080/v1", protocol: "openai" as const } };
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [gemma], get: async () => gemma }),
        endpointModels: {
            models: async () => ({
                models: [{ id: "gemma-3-4b", label: "Gemma 3 4B", contextWindow: 131_072, helperOnly: "no-tool-calls" as const }],
                default: "gemma-3-4b",
            }),
            voices: async () => [],
            forget: async () => {},
        },
    });

    const plan = await planTurn(services, turn({ agent: "endpoint/gemma", model: "gemma-3-4b" }), context);

    expect(plan).toMatchObject({ ok: false, code: "model-helper-only" });
    expect((plan as { message: string }).message).toBe(
        "Gemma 3 4B cannot call tools: its server reports a chat template with no tool calling, and an agent turn is made of tool calls, so nothing was sent. Pick a model that can for this chat. This one can still write commit messages, conversation titles and other one-shot jobs: set it for those in Sandbox ▸ Agent ▸ Jobs.",
    );
});

test("a turn on a model that writes no text is refused before anything is sent", async () => {
    const router = { id: "router", kind: "endpoint" as const, config: { baseUrl: "http://127.0.0.1:8080/v1", protocol: "openai" as const } };
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [router], get: async () => router }),
        endpointModels: {
            models: async () => ({ models: [{ id: "llama", label: "llama" }], others: [{ id: "d1", label: "d1 2B", produces: ["decisions"] }], default: "llama" }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    expect(await planTurn(services, turn({ agent: "endpoint/router", model: "d1" }), context)).toMatchObject({
        ok: false,
        code: "model-helper-only",
        message: "d1 2B writes no text, so it cannot run a chat and nothing was sent. Pick a model that can for this chat.",
    });
});

// An endpoint removed under a conversation that last ran on it (2026-11-09): the turn used to be accepted, set up, and
// failed uncoded by the credential resolver seconds later, a crash in Attention whose Continue could only fail again.
test("a turn on an endpoint no longer connected is refused before anything is sent, and says the ways on", async () => {
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [], get: async () => undefined }),
    });

    const plan = await planTurn(services, turn({ agent: "endpoint/anthropic-2", model: "claude-opus-5-5" }), context);

    expect(plan).toMatchObject({
        ok: false,
        code: "endpoint-gone",
        message:
            'The model endpoint "anthropic-2" is no longer connected to this sandbox, so nothing was sent. Pick another model to carry on, or add it back as an Endpoint capability.',
    });
});

// The free trial, retired on 2026-12-21. A conversation, automation or default saved on it reads as it was; its next
// turn is turned away before any credential is asked for, on whatever loop it names, with the code the composer reads as
// "pick or connect another model".
test.each(["native", "claude-code", "pi", "muse"] as const)("a turn on the retired free trial (%s) is refused before anything is sent", async (harness) => {
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [], get: async () => undefined }),
    });

    const plan = await planTurn(services, turn({ agent: "endpoint/free-trial", harness, model: "auto" }), context);

    expect(plan).toEqual({ ok: false, code: "trial-unavailable", message: "The free trial has ended. Connect your own AI plan in Sandbox ▸ Models to keep going." });
    expect(credentials).not.toHaveBeenCalled();
});

test("the same endpoint serving a large window is planned normally", async () => {
    const big = { id: "gpu-box", kind: "endpoint" as const, config: { baseUrl: "http://gpu.local:8000/v1", protocol: "openai" as const } };
    const services = servicesWith({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [big], get: async () => big }),
        endpointModels: {
            models: async () => ({ models: [{ id: "qwen3-coder", label: "Qwen3 Coder", contextWindow: 131_072 }], default: "qwen3-coder" }),
            voices: async () => [],
            forget: async () => {},
        },
    });

    const plan = await planTurn(services, turn({ agent: "endpoint/gpu-box", model: "qwen3-coder" }), context);

    expect(plan.ok).toBe(true);
});

// Between the two above: a window too small for a full turn but large enough to send one. The refusal gate stays
// silent and the trim does the work (context-trim.ts), which is only observable from here, since it is wired through
// planning. The card pins the full harness profile, so the window alone decides (harness-profile-plan.test.ts has the rest).
const smallWindow = async (window: number): Promise<ReturnType<typeof planTurn>> => {
    const card = {
        id: "tiny",
        kind: "localmodel" as const,
        config: { model: "meta-llama/x/Llama-3.2-3B-Instruct-Q4_K_M.gguf", context: "32768" as const, profile: "strong" as const },
    };
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [card], get: async () => card }),
        endpointModels: {
            models: async () => ({ models: [{ id: "llama", label: "Llama", contextWindow: window }], default: "llama" }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    return planTurn(services, turn({ agent: "endpoint/tiny", model: "llama" }), context);
};

test("a window under a full turn trims the guidance and says what it left out", async () => {
    const plan = await smallWindow(40_000);

    expect(plan.ok).toBe(true);
    const trimmed = plan as Extract<typeof plan, { ok: true }>;
    // The composed request carries the decision on, so the adapter sheds the same guidance the planner did.
    expect(trimmed.request.spec.contextTrim).toEqual({ guidance: true, base: false });
    // 40k holds the loop's own base, so it keeps it; what goes is everything this product would have added.
    expect(trimmed.contextTrim?.trim).toEqual({ window: 40_000, notes: true, guidance: true, base: false });
    expect(trimmed.request.spec.systemPrompt).toBeUndefined();
});

// 26k, not 16k: below about 22k the refusal gate fires first on this runtime (its floor plus the output reserve), and
// a trim cannot rescue a window the loop's own fixed cost already exceeds. The smallest tier's usable band on the
// Claude Code loop is the stretch between that floor and the next rung.
test("a window under the next rung swaps the base rather than sending none", async () => {
    const plan = await smallWindow(26_000);

    expect(plan.ok).toBe(true);
    const trimmed = plan as Extract<typeof plan, { ok: true }>;
    expect(trimmed.request.spec.contextTrim).toEqual({ guidance: true, base: true });
    // THE BUG THIS PINS: the swap is composed in planning, and a turn that carried the decision without the text
    // would reach the model with an empty system prompt instead of a short one.
    expect(trimmed.request.spec.systemPrompt).toContain("Everything past files and the shell is a shell command");
});

test("a window that holds a full turn is left alone", async () => {
    const plan = await smallWindow(131_072);

    expect(plan.ok).toBe(true);
    const full = plan as Extract<typeof plan, { ok: true }>;
    expect(full.request.spec.contextTrim).toBeUndefined();
    expect(full.contextTrim).toBeUndefined();
});

test("a harness refusal rides through with the credential resolver's own code", async () => {
    const message = "Your Claude sign-in expired.";
    credentials.mockResolvedValue({ ok: false, code: "claude-reauth", message });

    const plan = await planTurn(servicesWith({}), turn(), context);

    expect(plan).toMatchObject({ ok: false, code: "claude-reauth", message });
});

// what a permitted turn is handed

// Both native arms resolve a concrete model rather than trusting their runtime's default: Codex's own default can be
// rejected by a subscription, OpenCode's is a retired model id xAI rejects outright.

test("Codex resolves the catalog default when the turn pins no model", async () => {
    const services = servicesWith({
        codexThreadExists: async () => true,
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({ codex: [{ name: "sub", label: "sub" }], grok: [], kimi: [], gemini: [] }),
        }),
        codexModels: unstubbed<Services["codexModels"]>("codexModels", {
            models: async () => ({ models: [{ id: "gpt-5.6-codex", label: "GPT 5.6 Codex" }], default: "gpt-5.6-codex" }),
        }),
    });

    const plan = await planTurn(services, turn({ agent: "codex" }), context);

    expect(plan).toMatchObject({ ok: true, account: "codex-subscription" });
    expect((plan as { request: AgentRequest }).request.spec.model).toBe("gpt-5.6-codex");
});

// (2026-10-20) The translator's bench is how long a Codex rate limit lasts, which Codex never tells its client; the
// subscription turn carries it, judged by the one rule for the model it runs, so a wait known to be hours long is
// handed over at once.
test("a Codex subscription turn carries its allowance, read for the model it runs", async () => {
    const services = servicesWith({
        codexThreadExists: async () => true,
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({
                codex: [{ name: "sub", label: "sub", cooling: { until: 1_800_000_000, reason: "429" } }],
                grok: [],
                kimi: [],
                gemini: [],
            }),
        }),
        codexModels: unstubbed<Services["codexModels"]>("codexModels", {
            models: async () => ({ models: [{ id: "gpt-5.6-codex", label: "GPT 5.6 Codex" }], default: "gpt-5.6-codex" }),
        }),
    });

    // A person's own message, which goes whatever the records say: one the sandbox starts is held at the door (spent-door.ts).
    const plan = await planTurn(services, { ...turn({ agent: "codex" }), speaker: { kind: "person", email: "owner@example.com" } }, context);

    const credential = (plan as { request: AgentRequest }).request.credential;
    expect(credential.kind === "codex-endpoint" ? await credential.allowance?.capacity?.() : undefined).toEqual({
        kind: "spent",
        accounts: 1,
        reopensAt: 1_800_000_000,
        pool: undefined,
    });
});

// A turn nobody started acts as no one, so it reaches none of the sandbox's signed-in accounts. Denying the skills is
// half the answer: the skill files stay on disk still naming the account, and the one diagnostic the sandbox points at
// a withheld credential speaks only for approver gates, so an unexplained denial reads as a broken login and sends the
// turn looking for a way around it.
test("an unattended turn is told which signed-in accounts it cannot reach", async () => {
    const npmjs = { id: "npmjs", kind: "browser" as const, config: { platform: "npmjs" } };
    const services = harnessServices({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [npmjs] }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const plan = await planTurn(services, turn({ unattended: true, conversationId: "ci-fix-intentic-1" }), context);

    const request = (plan as { request: AgentRequest }).request;
    expect(request.policy.disallowedTools).toContain("Skill(npmjs)");
    // Asserted through the wire prompt, since a note the composer drops is a note the model never reads. The title
    // rides the chat row rather than the prompt, so the text is what has to carry the account's name.
    expect(request.spec.notes?.map((note: { title: string }) => note.title)).toContain(UNATTENDED_ACCOUNTS_TITLE);
    expect(wire(plan)).toContain("signed-in accounts are not loaded into it: `npmjs`");
    expect(wire(plan)).toContain("not a broken login");
});

test("a turn somebody started keeps the account, and is told nothing about a fence it is not behind", async () => {
    const npmjs = { id: "npmjs", kind: "browser" as const, config: { platform: "npmjs" } };
    const services = harnessServices({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [npmjs] }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const plan = await planTurn(services, turn({ conversationId: "chat-1" }), context);

    const request = (plan as { request: AgentRequest }).request;
    expect(request.policy.disallowedTools ?? []).not.toContain("Skill(npmjs)");
    // The text, not the title: titles ride the chat row and never reach the wire, so asserting one absent would pass
    // whether the note was there or not.
    expect(request.spec.notes?.map((note: { title: string }) => note.title) ?? []).not.toContain(UNATTENDED_ACCOUNTS_TITLE);
    expect(wire(plan)).not.toContain("signed-in accounts are not loaded into it");
});

test("Codex receives the connected browser granted to its role, and no other account", async () => {
    const writer: Role = { id: "reddit-writer", capabilities: ["reddit-radarsuspam"] };
    const reddit = { id: "reddit-radarsuspam", kind: "browser" as const, config: { platform: "reddit" } };
    const other = { id: "reddit-other", kind: "browser" as const, config: { platform: "reddit" } };
    const routed = { name: "browser", url: "http://127.0.0.1:1/mcp/browser", token: "conversation-bearer", timeoutMs: 120_000 };
    browserServers.mockResolvedValue({
        servers: [routed],
        accounts: { "reddit-radarsuspam": "identity" },
        ports: { identity: 41_111 },
        passkeys: { identity: "/state/identity/passkeys.json" },
    });
    const services = codexServices({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [reddit, other] }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [writer] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const plan = await planTurn(services, turn({ agent: "codex", actsAs: "reddit-writer", conversationId: "reddit-conversation" }), context);
    const request = (plan as { request: AgentRequest }).request;

    // The routers are made by this daemon and mounted on the turn's lease, so the turn's router can bring that profile
    // up later; Codex reaches them in `remote`, like every other runtime, ahead of the daemon's own servers on the same
    // lease (the gate its hooks call among them). Product health's server is not among them: it needs a PostHog card
    // this turn does not hold (`contributes.tools.needs`), while ChatGPT's needs the browser account it does.
    expect(browserServers).toHaveBeenCalledWith(
        [reddit],
        ROOT,
        expect.objectContaining({ routers: services.browserRouters }),
        true,
        "reddit-conversation",
        // No site the turn's accounts sign in on could be read (this suite stubs no card), so no account names a site.
        {},
    );
    const names = (request.tools.remote ?? []).map((tool) => tool.name);
    const browserIndex = names.indexOf("browser");
    expect(names.slice(0, browserIndex)).toEqual(expect.arrayContaining(["chatgpt", "inbox"]));
    expect(names.slice(browserIndex + 1)).toContain("gate");
    expect(names).not.toContain("product-health");
    expect(request.tools.remote?.filter((tool) => tool.name === "browser")).toEqual([routed]);
    expect(request.tools.sdkServers).toBeUndefined();
    expect(request.tools.browserPorts).toEqual({ identity: 41_111 });
    expect(request.tools.browserPasskeys).toEqual({ identity: "/state/identity/passkeys.json" });
    // And it is told what it mounted, from the registry the Claude Code loop reads (runtime-guidance.ts): the accounts'
    // browser by the name Codex lists it under, and none of the Claude Code loop's own tools.
    expect(request.spec.systemAppend).toContain("`mcp__browser__browser_navigate`");
    expect(request.spec.systemAppend).toContain("The owner's own browser refuses sites covered by these accounts");
    expect(request.spec.systemAppend).not.toContain("AskUserQuestion");
});

// OpenCode takes the same remote list now: the connected browser granted to the role reaches a Grok turn as it
// reaches Codex's, and no other account does.
test("Grok receives the connected browser granted to its role, and no other account", async () => {
    const writer: Role = { id: "reddit-writer", capabilities: ["reddit-radarsuspam"] };
    const reddit = { id: "reddit-radarsuspam", kind: "browser" as const, config: { platform: "reddit" } };
    const other = { id: "reddit-other", kind: "browser" as const, config: { platform: "reddit" } };
    const routed = { name: "browser", url: "http://127.0.0.1:1/mcp/browser", token: "conversation-bearer", timeoutMs: 120_000 };
    browserServers.mockResolvedValue({
        servers: [routed],
        accounts: { "reddit-radarsuspam": "identity" },
        ports: { identity: 41_111 },
        passkeys: {},
    });
    const services = servicesWith({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [reddit, other] }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [writer] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
        }),
    });

    const plan = await planTurn(services, turn({ agent: "grok", actsAs: "reddit-writer", conversationId: "reddit-conversation" }), context);
    const request = (plan as { request: AgentRequest }).request;

    expect(browserServers).toHaveBeenCalledWith(
        [reddit],
        ROOT,
        expect.objectContaining({ routers: services.browserRouters }),
        true,
        "reddit-conversation",
        // No site the turn's accounts sign in on could be read (this suite stubs no card), so no account names a site.
        {},
    );
    // Builtin extension tools ride before the browser and the daemon's own servers after it.
    const daemonOwn = new Set([
        "chatgpt",
        "inbox",
        "network",
        "product-health",
        "ui",
        "accounts",
        "secrets",
        "subagents",
        "watch",
        "deps",
        "diagnostics",
        "code",
        "terminal",
    ]);
    expect(request.tools.remote?.filter((tool) => !daemonOwn.has(tool.name))).toEqual([routed]);
    expect(request.tools.sdkServers).toBeUndefined();
    // 2026-10-25: OpenCode turns held the accounts' browser and were told nothing of it. Now they are, by the name
    // OpenCode's own tool list gives it.
    expect(request.spec.systemAppend).toContain(`\`${openCodeMounts("reddit-conversation", []).prefix}browser_browser_navigate\``);
});

test("Grok replaces a model its live catalog no longer offers, and keeps one it does", async () => {
    const services = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({
                default: "grok-4",
                models: [
                    { id: "grok-4", label: "Grok 4" },
                    { id: "grok-4-fast", label: "Grok 4 Fast" },
                ],
            }),
        }),
    });

    const retired = await planTurn(services, turn({ agent: "grok", model: "grok-code-fast-1" }), context);
    expect((retired as { request: AgentRequest }).request.spec.model).toBe("grok-4");

    const offered = await planTurn(services, turn({ agent: "grok", model: "grok-4-fast" }), context);
    expect((offered as { request: AgentRequest }).request.spec.model).toBe("grok-4-fast");
    // OpenCode holds one xAI auth, so every Grok turn attributes to the same account.
    expect(offered).toMatchObject({ account: "xai" });
});

// The checks-after-landing note only needs to be said once per conversation: by the second turn it is already in the
// session's own history. Compaction erases that history, so it is the one event that re-earns the note.
// A conversation as the registry has it: turns run, the turn a compaction happened under (compactedTurn), and the
// account its last turn actually ran on.
const conversationAt = (fields: { readonly turns: number; readonly compactedTurn?: number; readonly account?: string }): Services["agents"] =>
    unstubbed<Services["agents"]>("agents", {
        entry: () =>
            conversationAfter(fields.turns, {
                profile: { provider: "claude", harness: "native", ...(fields.account === undefined ? {} : { account: fields.account }) },
                ...(fields.compactedTurn === undefined ? {} : { compactedTurn: fields.compactedTurn }),
            }),
    });

// These services' workspace declares no repository checks, so no turn of theirs hears the note, its opening message
// included; when it is sent, to which runtime, and that it comes back after a compaction is turn-facts.integration.test.ts's.
test("a workspace whose repositories declare no end-of-turn check is not told of them, even on its opening message", async () => {
    const plan = await planTurn(harnessServices(), turn(), context);

    expect(wire(plan)).not.toContain(LANDING_CHECKS_NOTE_HEADER);
    expect(wire(plan)).not.toContain("Nothing holds your work back: you decide when it is done.");
});

test("a follow-up is not charged for it again: the note stands in the session's own history", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 3 }) });

    // A follow-up resumes the session that heard the opening notes.
    const plan = await planTurn(services, turn({ conversationId: "conv-1" }), {
        ...context,
        base: { ...context.base, spec: { ...context.base.spec, sessionId: "session-1" } },
    });

    // Nothing in front of the user's words: a turn already told everything costs nothing extra.
    expect(wire(plan)).toBe("do the thing");
});

test("a turn whose conversation was just compacted is not told of checks its workspace does not declare either", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 4, compactedTurn: 3 }) });

    const plan = await planTurn(services, turn({ conversationId: "conv-2" }), context);

    expect(wire(plan)).not.toContain(LANDING_CHECKS_NOTE_HEADER);
});

test("a compaction three turns back does not earn the note on every turn since", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 6, compactedTurn: 3 }) });

    const plan = await planTurn(services, turn({ conversationId: "conv-3" }), context);

    expect(wire(plan)).not.toContain(LANDING_CHECKS_NOTE_HEADER);
});

test("a card that drops the checks note is never told it, even on its opening message", async () => {
    const quiet: Role = { id: "quiet", capabilities: [], briefing: { omit: ["checks"] } };
    const services = harnessServices({ roles: unstubbed<Services["roles"]>("roles", { list: async () => [quiet] }) });

    const plan = await planTurn(services, turn({ actsAs: "quiet" }), context);

    expect(wire(plan)).not.toContain(LANDING_CHECKS_NOTE_HEADER);
});

// A conversation's account is latched at its first turn, like its folder. THE FAILURE THIS PREVENTS: an app-composed
// turn (the land-conflict errand) names no account, so the resolver re-picked one by headroom mid-conversation — and an
// account sitting idle BECAUSE it is refusing reads there as the emptiest, so the turn moved onto a seat the same
// conversation had already been refused by, retiring its warm session to get there.
test("a turn naming no account runs on the one this conversation last ran on", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 3, account: "the-account-that-ran-it" }) });

    await planTurn(services, turn({ conversationId: "conv-account" }), context);

    expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "the-account-that-ran-it" }));
});

// The picker stays the user's: a turn that names an account is a deliberate move, and the record must not undo it.
test("an account the turn names outranks the conversation's latched one", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 3, account: "the-account-that-ran-it" }) });

    await planTurn(services, turn({ conversationId: "conv-account", account: "the-account-the-user-picked" }), context);

    expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "the-account-the-user-picked" }));
});

// An organisation that turns an account's Claude Code off leaves it signing in fine and showing full headroom, so a
// conversation remembering it would be sent back to it turn after turn, refused each time. THE FAILURE THIS PREVENTS:
// the seat mark was read only by the unnamed pick, and every later turn names its account through routingFor.
describe("a conversation whose account can no longer serve it", () => {
    const moves: [string, string][] = [];
    const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };
    // The seat mark and what the provider says when the account is re-tested, both the test's to change.
    const SEAT_OFF = { at: 0, reason: "Your organization has disabled Claude Code." };
    const fleet = (ready: boolean, seat: ReturnType<typeof marked> = marked()): Services =>
        harnessServices({
            agents: unstubbed<Services["agents"]>("agents", {
                entry: () => conversationAfter(3, { profile: { provider: "claude", harness: "native", account: "seatless" } }),
                switchAccount: async (id: string, account: string) => {
                    moves.push([id, account]);
                    return undefined;
                },
            }),
            claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
                list: async () => [
                    { id: "seatless", label: "seatless", connectedAt: 0 },
                    ...(ready ? [{ id: "spare", label: "spare", connectedAt: 1 }] : []),
                ],
            }),
            claudeSeats: memorySeats(seat.marks),
            claudeSeatCheck: scriptedSeatCheck({ seats: memorySeats(seat.marks), answer: () => seat.probe.answer, now: () => seat.now }).check,
            // Without a spare this is a single-account user: an unread connected spare still qualifies for a move.
            // The refused seat reads emptiest, as a seat nothing ran on does.
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
                read: async () => (ready ? { seatless: { ...roomy, groups: [] }, spare: roomy } : { seatless: { ...roomy, groups: [] } }),
            }),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
        });

    const marked = () => ({
        marks: { seatless: SEAT_OFF },
        probe: { answer: STILL_OFF },
        now: Date.now(),
    });

    beforeEach(() => {
        moves.length = 0;
    });

    test("moves the turn to a ready account, and the conversation with it", async () => {
        const services = fleet(true);

        await planTurn(services, turn({ conversationId: "conv-seat" }), context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "spare" }));
        expect(moves).toEqual([["conv-seat", "spare"]]);
    });

    // THE FAILURE THIS PREVENTS: the move was only logged, so the chat found itself on another account with nothing said,
    // while the refusal above still told the reader the turn had not run (2026-10-28).
    test("says the move on the turn's own run, naming both accounts and the provider's reason", async () => {
        const services = fleet(true);
        const notes: TranscriptRow[] = [];
        const run = unstubbed<LiveRun>("run", { done: false, expired: () => false, note: (row: TranscriptRow) => void notes.push(row) });
        services.conversations.holdings(RUNS).hold("conv-seat", "conv-seat", run);

        await planTurn(services, turn({ conversationId: "conv-seat" }), context);

        expect(notes).toEqual([
            accountMovedRow({ why: "refused", from: "seatless", to: "spare", said: "Your organization has disabled Claude Code." }),
        ]);
    });

    test("holds the turn with the account's own reason when no account can serve it, before anything spawns", async () => {
        const plan = await planTurn(fleet(false), turn({ conversationId: "conv-seat" }), context);

        expect(plan).toMatchObject({ ok: false, code: "claude-not-entitled", account: "seatless" });
        expect(plan.ok ? "" : plan.message).toContain("Your organization has disabled Claude Code.");
        expect(credentials).not.toHaveBeenCalled();
        expect(moves).toEqual([]);
    });

    // Naming the account the conversation already runs on names nothing new: a Continue, a held turn's re-run, a composer
    // still holding its pick. THE FAILURE THIS PREVENTS: judged as a fresh attempt, a re-run after a refusal went back to
    // the refused account and was refused again, while another account had room (2026-10-28).
    test("moves a turn naming the conversation's own account off it, when another account can serve", async () => {
        const services = fleet(true);

        await planTurn(services, turn({ conversationId: "conv-seat", account: "seatless" }), context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "spare" }));
        expect(moves).toEqual([["conv-seat", "spare"]]);
    });

    // With nowhere else to go, a person asking for the account gets the provider's own answer at once: the one-token
    // re-test, not a whole turn spawned to be refused. An answer lifts the mark and the turn runs there.
    test("re-tests the account a turn names when no other can serve: held if still refused, run if access is back", async () => {
        const seat = marked();
        const services = fleet(false, seat);

        const refused = await planTurn(services, turn({ conversationId: "conv-seat", account: "seatless" }), context);
        expect(refused).toMatchObject({ ok: false, code: "claude-not-entitled", account: "seatless" });
        expect(credentials).not.toHaveBeenCalled();

        seat.probe.answer = BACK_ON;
        await planTurn(services, turn({ conversationId: "conv-seat", account: "seatless" }), context);
        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "seatless" }));
        expect([Object.keys(seat.marks), moves]).toEqual([[], []]);
    });

    // THE FAILURE THIS PREVENTS: turns kept off the marked account meant none ran there to lift the mark, so a user
    // with one account stayed held after their admin turned access back on.
    test("runs the turn on the account again once a re-test finds its access back", async () => {
        const seat = marked();
        const services = fleet(false, seat);
        expect(await planTurn(services, turn({ conversationId: "conv-seat" }), context)).toMatchObject({ ok: false, code: "claude-not-entitled" });

        seat.probe.answer = BACK_ON;
        seat.now += 2 * FIRST_RECHECK_MS;
        await planTurn(services, turn({ conversationId: "conv-seat" }), context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "seatless" }));
        expect([Object.keys(seat.marks), moves]).toEqual([[], []]);
    });
});

// The records can be wrong about a spent allowance (a limit reset claimed, a plan upgraded), and a turn moved off before
// anything was sent never proves them wrong. THE FAILURE THIS PREVENTS: a pick of the account the conversation already
// ran on read as "nothing new", so every press after a limit reset went to another account (2026-11-12).
describe("a conversation on an account the records call spent", () => {
    const moves: [string, string][] = [];
    const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };
    const SPENT = { at: Date.now(), kind: "limit" as const, message: "You've hit your session limit", account: "home" };
    const PERSON = { kind: "person" as const, email: "owner@example.com" };
    const fleet = (): Services =>
        harnessServices({
            agents: unstubbed<Services["agents"]>("agents", {
                entry: () => conversationAfter(3, { profile: { provider: "claude", harness: "native", account: "home" } }),
                switchAccount: async (id: string, account: string) => {
                    moves.push([id, account]);
                    return undefined;
                },
            }),
            claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
                list: async () => [
                    { id: "home", label: "home@example.com", connectedAt: 0 },
                    { id: "spare", label: "spare@example.com", connectedAt: 1 },
                ],
            }),
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ home: roomy, spare: roomy }) }),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: [SPENT] }) }),
        });

    beforeEach(() => {
        moves.length = 0;
    });

    test("moves a turn nobody picked an account for, and says it was the allowance rather than the plan", async () => {
        const services = fleet();
        const notes: TranscriptRow[] = [];
        const run = unstubbed<LiveRun>("run", { done: false, expired: () => false, note: (row: TranscriptRow) => void notes.push(row) });
        services.conversations.holdings(RUNS).hold("conv-spent", "conv-spent", run);

        await planTurn(services, { ...turn({ conversationId: "conv-spent" }), speaker: PERSON }, context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "spare" }));
        expect(moves).toEqual([["conv-spent", "spare"]]);
        expect(notes).toEqual([
            accountMovedRow({
                why: "spent",
                from: "home@example.com",
                to: "spare@example.com",
                said: `"home@example.com" has used up its allowance, and "spare@example.com" has 80% left`,
            }),
        ]);
    });

    test("runs a person's hand pick on the account whatever the records say, the conversation's own account included", async () => {
        const services = fleet();

        await planTurn(services, { ...turn({ conversationId: "conv-spent", account: "home", accountPicked: true }), speaker: PERSON }, context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "home" }));
        expect(moves).toEqual([]);
    });

    test("still moves a pick the sandbox carries into a turn it started by itself", async () => {
        const services = fleet();

        await planTurn(
            services,
            { ...turn({ conversationId: "conv-spent", account: "home", accountPicked: true }), resume: "restart" as const },
            context,
        );

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "spare" }));
        expect(moves).toEqual([["conv-spent", "spare"]]);
    });
});

// A person the owner held to some AI accounts (Access ▸ People) spends only those, whoever started the conversation and
// whatever the runtime's own picker would choose: the account is decided at planning, before any arm resolves one.
describe("a conversation working for someone held to some AI accounts", () => {
    const moves: [string, string][] = [];
    const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };
    const fleet = (aiAccounts: readonly string[], remembered?: string): Services =>
        harnessServices({
            agents: unstubbed<Services["agents"]>("agents", {
                entry: () => conversationAfter(3, { profile: { provider: "claude", harness: "native", ...opt("account", remembered) } }),
                switchAccount: async (id: string, account: string) => {
                    moves.push([id, account]);
                    return undefined;
                },
            }),
            claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
                list: async () => [
                    { id: "owners", label: "Owner's", connectedAt: 0 },
                    { id: "team", label: "Team", connectedAt: 1 },
                ],
            }),
            claudeSeats: memorySeats({}),
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ owners: roomy, team: roomy }) }),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
            accountReach: async () => ({ kind: "some", lists: [new Set(aiAccounts)], who: ["bob@example.com"] }),
        });

    beforeEach(() => {
        moves.length = 0;
    });

    test("refuses an account the turn names outside their list, before anything spawns", async () => {
        const plan = await planTurn(fleet(["claude:team"]), turn({ conversationId: "conv-reach", account: "owners" }), context);

        expect(plan).toMatchObject({ ok: false, code: "account-not-allowed", account: "owners" });
        expect(plan.ok ? "" : plan.message).toContain(`"Team"`);
        expect(credentials).not.toHaveBeenCalled();
    });

    test("a turn refused before it runs leaves the arming an earlier turn on the conversation left", async () => {
        const services = fleet(["claude:team"]);
        const withChildren: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };

        const planned = await planTurn(services, turn({ conversationId: "conv-kept", account: "team" }), withChildren);
        expect(planned.ok).toBe(true);
        expect(supervisorFor(services.conversations, "conv-kept")).toBe(withChildren.children);

        const refused = await planTurn(services, turn({ conversationId: "conv-kept", account: "owners" }), withChildren);
        expect(refused).toMatchObject({ ok: false, code: "account-not-allowed" });
        expect(supervisorFor(services.conversations, "conv-kept")).toBe(withChildren.children);
    });

    test("moves a conversation remembering another account onto theirs", async () => {
        const services = fleet(["claude:team"], "owners");

        await planTurn(services, turn({ conversationId: "conv-reach" }), context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "team" }));
        expect(moves).toEqual([["conv-reach", "team"]]);
    });

    test("pins a turn left to the pick to an account of theirs", async () => {
        const services = fleet(["claude:team"]);

        await planTurn(services, turn({ conversationId: "conv-reach" }), context);

        expect(credentials).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account: "team" }));
        expect(moves).toEqual([]);
    });
});

// A conversation with no turn behind it has nothing to latch, and that is the one case the headroom pick exists for.
test("a conversation that has never run leaves the account to the resolver's own pick", async () => {
    const services = harnessServices({ agents: conversationAt({ turns: 0 }) });

    await planTurn(services, turn({ conversationId: "conv-fresh" }), context);

    expect(credentials.mock.calls[0]?.[1]).not.toHaveProperty("account");
});

test("a holdout assigns one balanced arm deterministically per conversation", () => {
    for (let index = 0; index < 20; index += 1) {
        const id = `conversation-${index}`;
        expect(experimentArm("tool-search", id, 0.5)).toBe(experimentArm("tool-search", id, 0.5));
    }
    const arms = new Set(Array.from({ length: 100 }, (_, index) => experimentArm("tool-search", `conversation-${index}`, 0.5)));
    expect(arms).toEqual(new Set([true, false]));
});

// With the experiment name baked into the hash, two experiments running at once draw independent buckets per
// conversation instead of always agreeing.
test("two experiments draw independent arms for the same conversation", () => {
    const together = Array.from({ length: 200 }, (_, index) => {
        const id = `conversation-${index}`;
        return experimentArm("tool-search", id, 0.5) === experimentArm("workspace-map", id, 0.5);
    }).filter(Boolean).length;
    // Independent draws agree about half the time. Perfect agreement is the bug this guards.
    expect(together).toBeGreaterThan(60);
    expect(together).toBeLessThan(140);
});

test("the account the credential resolver answered with becomes the turn's attribution key", async () => {
    const plan = await planTurn(harnessServices(), turn(), context);

    expect(plan).toMatchObject({ ok: true, account: "acc-1" });
});

// what the runtime's declared record takes off the request

// The route already folds the turn's posture into the request before an arm is picked, so this edits context, not the
// turn.
const asking = (overrides: {
    readonly spec?: Pick<TurnSpec, "effort" | "fast">;
    readonly policy?: Pick<TurnPolicy, "permissionMode">;
}): TurnContext => ({
    ...context,
    base: { ...base, spec: { ...base.spec, ...overrides.spec }, policy: { ...base.policy, ...overrides.policy } },
});

// A Grok turn on OpenCode.
const openCodeServices = (): Services =>
    servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
        }),
    });

// OpenCode parks the asks its rulebook leaves open on per-tool cards, so the ask-each-tool posture reaches Grok too; what a
// plan-only runtime is handed is pinned on the rule itself (honoured.test.ts).
test("OpenCode is handed the permission mode the turn asked for", async () => {
    const asked = await planTurn(openCodeServices(), turn({ agent: "grok" }), asking({ policy: { permissionMode: "default" } }));
    expect((asked as { request: AgentRequest }).request.policy.permissionMode).toBe("default");

    const planning = await planTurn(openCodeServices(), turn({ agent: "grok" }), asking({ policy: { permissionMode: "plan" } }));
    expect((planning as { request: AgentRequest }).request.policy.permissionMode).toBe("plan");
});

// Codex answers its own approval requests by mode (codex-approvals.ts), so the ask-each-tool posture reaches it.
test("Codex is handed the permission mode the turn asked for", async () => {
    const asked = await planTurn(codexServices(), turn({ agent: "codex" }), asking({ policy: { permissionMode: "default" } }));
    expect((asked as { request: AgentRequest }).request.policy.permissionMode).toBe("default");
});

test("the Claude Code loop keeps every mode: it is the runtime that honours them", async () => {
    const plan = await planTurn(harnessServices(), turn(), asking({ policy: { permissionMode: "default" } }));

    expect((plan as { request: AgentRequest }).request.policy.permissionMode).toBe("default");
});

// the shell door's arming: the supervisor a turn may spawn and hand work on through, read by `agents spawn`, `agents
// delegate` and every link card's `delegate`; one turn's arming must not outlive it into a turn that may not.

test("a turn whose role may not delegate takes back the arming an earlier turn on the conversation left", async () => {
    const lean: Role = { id: "lean", capabilities: [] };
    const services = harnessServices({
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [lean] }),
        toolCeiling: async (_conversation, _people, _services, role) => (role?.id === "lean" ? { delegate: false } : undefined),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });
    const withChildren: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };

    await planTurn(services, turn({ conversationId: "c-arm" }), withChildren);
    expect(supervisorFor(services.conversations, "c-arm")).toBe(withChildren.children);

    await planTurn(services, turn({ conversationId: "c-arm", actsAs: "lean" }), withChildren);
    expect(supervisorFor(services.conversations, "c-arm")).toBeUndefined();
});

// the JS execution backend: planned with the request, only where the runtime hosts it

test("a Claude turn carries the JS backend's plan, the turn tree, spawn beside its shell", async () => {
    const plan = await planTurn(harnessServices(), turn(), context);

    expect((plan as { request: AgentRequest }).request.tools.jsExecution).toMatchObject({
        cwd: ROOT,
        // An unfenced card with a shell also reads the daemon's records (js-runtime.ts), never writes them.
        readRoots: [ROOT, tmpdir(), ...RECORD_READ_ROOTS],
        writeRoots: [ROOT],
        allowSpawn: true,
    });
});

// Code-only and shell-only are independent switches, not one control under two names: turning off shell still mounts
// the JS backend, and turning off code still keeps Bash. Each card's shelves are its access: the ceiling an access
// profile listing it holds the turn to, which the chain answers per role.
test("a card's access decides each backend on its own: code-only, and shell-only, both plan exactly what they say", async () => {
    const cards: Role[] = [
        { id: "code-only", capabilities: [] },
        { id: "shell-only", capabilities: [] },
    ];
    const heldTo = (role: string | undefined): ToolCeiling | undefined => {
        if (role === "code-only") {
            return { shell: false };
        }
        return role === "shell-only" ? { code: false } : undefined;
    };
    const services = harnessServices({
        roles: unstubbed<Services["roles"]>("roles", { list: async () => cards }),
        toolCeiling: async (_conversation, _people, _services, role) => heldTo(role?.id),
    });

    const codeOnly = (await planTurn(services, turn({ actsAs: "code-only" }), context)) as { request: AgentRequest };
    expect(codeOnly.request.tools.jsExecution).toMatchObject({ allowSpawn: false });
    expect(codeOnly.request.policy.disallowedTools).toContain("Bash");

    const shellOnly = (await planTurn(services, turn({ actsAs: "shell-only" }), context)) as { request: AgentRequest };
    expect(shellOnly.request.tools.jsExecution).toBeUndefined();
    expect(shellOnly.request.policy.disallowedTools ?? []).not.toContain("Bash");
});

// OpenCode hosts it as the door's `code` server, its scripts consulted against the gate its loop attaches to the relay.
test("native Grok is handed the js backend's plan, and the `code` server rides its remote list", async () => {
    const grokServices = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
        }),
    });
    const plan = await planTurn(grokServices, turn({ agent: "grok" }), context);
    expect(plan).toMatchObject({ ok: true });
    // SAFETY: an armed plan carries its request, which the line above checked.
    const request = (plan as { request: AgentRequest }).request;

    expect(request.tools.jsExecution).toMatchObject({ allowSpawn: true });
    expect(request.tools.remote?.map((tool) => tool.name)).toContain("code");
});

// Codex hosts it as the door's `code` server, its scripts consulted against the turn's gate.
test("native Codex is handed the js backend's plan, and the `code` server rides its remote list", async () => {
    const plan = await planTurn(codexServices(), turn({ agent: "codex" }), context);
    expect(plan).toMatchObject({ ok: true });
    // SAFETY: an armed plan carries its request, which the line above checked.
    const request = (plan as { request: AgentRequest }).request;

    expect(request.tools.jsExecution).toMatchObject({ allowSpawn: true });
    expect(request.tools.remote?.map((tool) => tool.name)).toContain("code");
});

// Codex forwards reasoning effort (modelReasoningEffort), and OpenCode sends it as the session's model variant where the
// model declares that tier; a runtime whose record says it takes none is handed none (capabilities.effort).
test("effort reaches the runtimes that forward it", async () => {
    const codex = await planTurn(codexServices(), turn({ agent: "codex" }), asking({ spec: { effort: "high" } }));
    expect((codex as { request: AgentRequest }).request.spec.effort).toBe("high");

    const grokServices = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-3-mini", models: [{ id: "grok-3-mini", label: "Grok 3 Mini", efforts: ["low", "high"] }] }),
        }),
    });
    const grok = await planTurn(grokServices, turn({ agent: "grok" }), asking({ spec: { effort: "high" } }));
    expect((grok as { request: AgentRequest }).request.spec.effort).toBe("high");
});

// Fast speed passes two gates: the runtime's declared capability, and the route — a codex/grok/endpoint turn riding the
// Claude Code harness inherits its record, which the harness refuses fast mode for on a non-Anthropic endpoint.
test("fast speed reaches a native Claude turn", async () => {
    const plan = await planTurn(harnessServices(), turn(), asking({ spec: { fast: true } }));

    expect((plan as { request: AgentRequest }).request.spec.fast).toBe(true);
});

test("fast speed is withheld from a routed turn, whose endpoint the harness would refuse", async () => {
    // Routed means the resolver returns an endpoint, not an OAuth token, as a codex/grok/kimi/gemini turn does in
    // production.
    credentials.mockResolvedValue({
        ok: true,
        credentials: { endpoint: { baseUrl: "http://127.0.0.1:8788", authToken: "local", model: "gpt-5.6-codex" }, account: "sub" },
    });
    const routed = await planTurn(harnessServices(), turn({ agent: "codex", harness: "claude-code" }), asking({ spec: { fast: true } }));
    const request = (routed as { request: AgentRequest }).request;

    // The turn really did take the harness arm and really is routed: otherwise this asserts nothing.
    expect(request.credential).toEqual({ kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" });
    expect(request.spec.fast).toBeUndefined();
});

test("fast speed reaches a native Codex turn, which asks for its own fast tier", async () => {
    const codex = await planTurn(codexServices(), turn({ agent: "codex" }), asking({ spec: { fast: true } }));
    expect((codex as { request: AgentRequest }).request.spec.fast).toBe(true);
});

test("fast speed is withheld from a runtime that cannot ask for it", async () => {
    const grok = await planTurn(openCodeServices(), turn({ agent: "grok" }), asking({ spec: { fast: true } }));
    expect((grok as { request: AgentRequest }).request.spec.fast).toBeUndefined();
});

// A runtime that can't enter the turn's mount namespace is only cwd'd into its worktree, so an absolute /work path
// would otherwise reach the shared checkout; the note keeps it inside its own branch, in full once then as compact
// reminders.
test("a cwd-isolated runtime gets one worktree explanation, then compact reminders; a namespaced one is told its root is its own, once", async () => {
    const isolated: TurnContext = { ...context, localCwd: `${HISTORY_ROOT}/worktrees/abc/work`, effectiveCwd: `${HISTORY_ROOT}/worktrees/abc/work` };
    // OpenCode has no spawn seam of ours, so it stays on the cwd side; Codex runs under the Claude Code loop, whose
    // app-server is a child process nsenter can place in the namespace.
    const grokServices = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
        }),
    });

    const grok = await planTurn(grokServices, turn({ agent: "grok" }), isolated);
    const prompt = wire(grok);
    expect(prompt).toContain(`${HISTORY_ROOT}/worktrees/abc/work`);
    expect(prompt).toContain("do the thing");

    const followup = await planTurn(grokServices, turn({ agent: "grok" }), {
        ...isolated,
        base: { ...isolated.base, spec: { ...isolated.base.spec, sessionId: "session-1" } },
    });
    const followupPrompt = wire(followup);
    const sharedCheckout = "/nowhere/turn-plan";
    expect(followupPrompt).toContain("is the shared checkout, not this branch");
    expect(followupPrompt).toContain(sharedCheckout);
    expect(followupPrompt).not.toContain(`${HISTORY_ROOT}/worktrees/abc/work`);

    // Its root IS its worktree (a bind mount), so the note says the shared checkout is not on this filesystem: on
    // 2026-11-11 a task told to repair `/work/<repo>/.git` rewrote its own checkout's pointer instead.
    for (const namespaced of [
        await planTurn(harnessServices(), turn(), isolated),
        await planTurn(codexServices(), turn({ agent: "codex" }), isolated),
    ]) {
        expect(wire(namespaced)).toContain(ownCheckoutNote(sharedCheckout, false).text);
        expect(wire(namespaced)).not.toMatch(/relative paths/i);
    }
    const namespacedFollowup = await planTurn(harnessServices(), turn(), {
        ...isolated,
        base: { ...isolated.base, spec: { ...isolated.base.spec, sessionId: "session-1" } },
    });
    expect(wire(namespacedFollowup)).not.toContain(WORKTREE_NOTE_HEADER);
});

test("a main-tree turn is told its root is the shared checkout, on its opening message only", async () => {
    const plan = await planTurn(codexServices(), turn({ agent: "codex" }), context);

    // Its root is the shared checkout and nothing lands, which the system block no longer claims either way.
    expect(wire(plan)).toBe(composeWirePrompt([sharedTreeNote("/nowhere/turn-plan")], "do the thing"));
});

test("no runtime is told of end-of-turn checks its workspace does not declare, on the main tree or in its own worktree", async () => {
    const isolated: TurnContext = { ...context, localCwd: `${HISTORY_ROOT}/worktrees/abc/work`, effectiveCwd: `${HISTORY_ROOT}/worktrees/abc/work` };

    // Every runtime is told the same thing about checks (turn-facts.integration.test.ts sends it to each where they run):
    // here, in a workspace that declares none, nothing.
    for (const plan of [
        await planTurn(harnessServices(), turn(), context),
        await planTurn(harnessServices(), turn(), isolated),
        await planTurn(codexServices(), turn({ agent: "codex" }), context),
        await planTurn(codexServices(), turn({ agent: "codex" }), isolated),
    ]) {
        expect(wire(plan)).not.toContain(LANDING_CHECKS_NOTE_HEADER);
        expect(wire(plan)).not.toContain("Do not run or announce them yourself");
    }
});

// The pre-turn rebase says nothing to the model: telling it only bought a verification sweep reported passing. The human
// still sees it in the transcript's worktree frame.
test("a rebased branch says nothing to any runtime", async () => {
    const isolated: TurnContext = {
        ...context,
        localCwd: `${HISTORY_ROOT}/worktrees/abc/work`,
        effectiveCwd: `${HISTORY_ROOT}/worktrees/abc/work`,
    };

    for (const plan of [await planTurn(harnessServices(), turn(), isolated), await planTurn(codexServices(), turn({ agent: "codex" }), isolated)]) {
        expect(wire(plan)).not.toContain("rebased");
    }
});

// the turn's standing instructions, on every runtime that will take them

// A turn on Codex, Grok or Gemini could silently run without the owner's system prompt or role note, with nothing on
// screen saying so. Asserts which field each runtime gets, not the wording (system-prompt.test.ts's subject).
const CUSTOM_PROMPT = "You write release notes.";
const customSettings = (): SandboxSettings => SandboxSettingsSchema.parse({ systemPromptMode: "custom", systemPrompt: CUSTOM_PROMPT });

const withSettings = (services: Services, settings: SandboxSettings): Services => ({
    ...services,
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => settings }),
});

test("a runtime that replaces is handed the owner's prompt", async () => {
    const claude = await planTurn(withSettings(harnessServices(), customSettings()), turn(), context);
    expect((claude as { request: AgentRequest }).request.spec.systemPrompt).toBe(CUSTOM_PROMPT);

    // Native Codex takes a replacement too, through its own config keys (codex-instructions.ts).
    const codex = await planTurn(withSettings(codexServices(), customSettings()), turn({ agent: "codex" }), context);
    expect((codex as { request: AgentRequest }).request.spec.systemPrompt).toBe(CUSTOM_PROMPT);

    // OpenCode takes a replacement too: the turn runs on the daemon's blank-base agents, so the owner's text is the whole
    // system prompt (opencode-config.ts OPENCODE_AGENTS).
    const grokServices = servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", {
            shielded: async () => true,
            connected: async () => true,
            xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
        }),
    });
    const grok = await planTurn(withSettings(grokServices, customSettings()), turn({ agent: "grok" }), context);
    expect((grok as { request: AgentRequest }).request.spec.systemPrompt).toBe(CUSTOM_PROMPT);
    expect((grok as { request: AgentRequest }).request.spec.systemAppend).toBeUndefined();
});

// `refs/` (excluded from scanners) and `public/` (served on the open internet) must reach a runtime with no other way
// to learn them, like Codex; the Claude Code loop composes them itself and must not be told twice.
test("a native runtime is told the workspace conventions; the Claude Code loop is not told twice", async () => {
    const codex = await planTurn(codexServices(), turn({ agent: "codex" }), context);
    expect((codex as { request: AgentRequest }).request.spec.systemAppend).toContain("`refs/`");

    const claude = await planTurn(harnessServices(), turn(), context);
    expect((claude as { request: AgentRequest }).request.spec.systemAppend).toBeUndefined();
});

// A rule's command must run inside the turn's namespace, not the daemon's: the daemon-side worktree has empty
// dependency directories (isolation.ts), so an unqualified command fails. `bash -c` with the whole line quoted keeps a
// shell line as nsenter's single argv.
test("a rule's command enters the turn's namespace, and only when there is one", () => {
    const anchored = ruleCommandIn(`cd intentic && pnpm lint`, { pid: 4242, cwd: WORKSPACE_ROOT, plan: {} as never, dispose: () => undefined });
    expect(anchored).toContain(`nsenter --mount=/proc/4242/ns/mnt`);
    expect(anchored).toContain(`--wdns=${WORKSPACE_ROOT}`);
    // Strips the daemon's PWD/OLDPWD so the command's relative cd resolves against nsenter's cwd, not an inherited
    // stale one.
    expect(anchored).toContain(`env -u PWD -u OLDPWD`);
    // The whole line is one argument, so the `&&` is the inner shell's rather than the outer one's.
    expect(anchored).toMatch(/bash -c '.*pnpm lint.*'/u);

    // An unisolated turn already runs where it means to; wrapping it would only add a process.
    expect(ruleCommandIn(`pnpm lint`, undefined)).toBe(`pnpm lint`);
});

// Inside the namespace the directory comes from `--wdns`, not from the cwd the daemon-side process was handed, so a
// rule naming a repository has to say so this far down or it runs at the root of the worktree while every other part
// of the system agrees it is running in the repository.
test("a rule naming a repository enters the namespace inside that repository", () => {
    const anchor = { pid: 4242, cwd: WORKSPACE_ROOT, plan: {} as never, dispose: () => undefined };
    expect(ruleCommandIn(`pnpm verify:push`, anchor, `intentic`)).toContain(`--wdns=${WORKSPACE_ROOT}/intentic`);
    // "root" is the workspace's own repository, which is where an unaimed command already runs.
    expect(ruleCommandIn(`pnpm verify:push`, anchor, `root`)).toContain(`--wdns=${WORKSPACE_ROOT}`);
});

// A helper's request on the Claude Code arm: the credential a turn would spend, behind the gateway like a turn's, and
// nothing else, since its prompt is everything the model reads.
test("a sealed request on the harness arm is planned with its credential and nothing mounted", async () => {
    const sealed: TurnContext = {
        ...context,
        base: {
            ...base,
            spec: { ...base.spec, model: "claude-haiku-4-5", systemPromptMode: "custom", systemPrompt: "Answer exactly." },
            policy: { sealed: true },
        },
    };
    const services = servicesWith({});

    const plan = await services.adapters.for("claude", "claude-code").preflight(services, turn({ model: "claude-haiku-4-5" }), sealed, []);
    if (!plan.ok) {
        throw new Error(`planning refused the sealed request: ${plan.message}`);
    }

    expect(plan.account).toBe("acc-1");
    expect(plan.request.tools).toEqual({});
    expect(plan.request.policy).toEqual({ sealed: true });
    expect(plan.request.spec).toMatchObject({ model: "claude-haiku-4-5", systemPromptMode: "custom", systemPrompt: "Answer exactly." });
    expect(Object.keys(plan.request.hooks)).toEqual(["cards"]);
    expect(browserServers).not.toHaveBeenCalled();
});

// Planning goes on after the arm mounted the turn's tools; a plan that never reaches its loop had nothing to release them.
test("a turn whose guidance cannot be composed gives back the tools its arm mounted", async () => {
    const services = codexServices({
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        hostReach: async () => {
            throw new Error("the roster is unreadable");
        },
    });
    const lease = jest.spyOn(services.turnMounts, "lease");
    await expect(planTurn(services, turn({ agent: "codex", conversationId: "conv-lost" }), context)).rejects.toThrow("the roster is unreadable");
    expect(lease).toHaveBeenCalledTimes(1);
    expect(services.turnMounts.mountedIn("conv-lost").size).toBe(0);
});

// The daemon knows who wrote; the model is told, in a sandbox somebody else was invited to (agent/context/speaker-note.ts).
test("a turn in a sandbox several people use says whose words it carries, right above them", async () => {
    const services = harnessServices({
        members: unstubbed<Services["members"]>("members", { list: async () => [{ email: "bo@example.com", tier: "collaborator" as const }] }),
        ownerEmail: async () => "ada@example.com",
    });
    const told = wire(await planTurn(services, turn({ speaker: { kind: "person", email: "bo@example.com", name: "Bo" } }), context));
    expect(told).toContain("## Who is speaking\n\nThe message below is from Bo (bo@example.com), who was given limited access to this sandbox");
    expect(wire(await planTurn(services, turn({ speaker: { kind: "sandbox", source: "watch" } }), context))).not.toContain("Who is speaking");
});
