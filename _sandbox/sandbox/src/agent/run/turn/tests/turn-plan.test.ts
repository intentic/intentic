import { openCodeMounts } from "../../../../runtimes/opencode/opencode-mcp.js";
import { tmpdir } from "node:os";
import { HISTORY_ROOT } from "@intentic/constants";
import type { AgentHarness } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../../composition.js";
import { unstubbed } from "@intentic/testing";
import { conversationAfter } from "../../../../conversations/registry/agents-store.testing.js";
import { testConfig } from "../../../../env.config.testing.js";
import { memorySeats } from "../../../providers/claude/claude-seats.testing.js";
import type { AgentRequest, TurnPolicy, TurnSpec } from "../../../providers/agent-request.js";
import { ownCheckoutNote } from "../../../prompt/turn-preamble.js";
import type { TurnContext } from "../../../providers/adapter.js";
import { RECORD_READ_ROOTS } from "../../../../execution/js-runtime.js";
import { planTurn } from "../turn-plan.js";
import { type ChildSupervisor, supervisorFor } from "../../../subagents/children.js";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { type LiveRun, RUNS } from "../../../../conversations/actor/conversation-holdings.js";
import { opt } from "../../../../opt.js";
import { base, budgetOn, codexServices, context, harnessServices, memoryReading, ROOT, servicesWith, turn, wire } from "../turn-plan.testing.js";
import * as harnessCredentialsOriginal from "../../../providers/harness-credentials.js";
import { WORKTREE_NOTE_HEADER } from "../../../../sessions/vocabulary/prompt-envelope.js";

// What a turn is allowed to run on, and what it's handed once it may; session-resume rules live with the route instead
// (app.integration.test.ts), and what the facts decide alone with turn-decision.test.ts. A refusal is a value
// (`ok: false` + code), assertable without a stream.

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

// The request a permitted turn runs on.
const planned = async (services: Services, input = turn(), turnContext: TurnContext = context): Promise<AgentRequest> => {
    const plan = await planTurn(services, input, turnContext);
    if (!plan.ok) {
        throw new Error(`refused: ${plan.message}`);
    }
    return plan.request;
};
const credentialAccount = (): unknown => (credentials.mock.calls.at(-1)?.[1] as { account?: string } | undefined)?.account;

const cards = (...list: Capability[]): Pick<Services, "capabilities"> => ({
    capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => list, get: async (id) => list.find((card) => card.id === id) }),
});
const rolesOf = (...list: Role[]): Pick<Services, "roles"> => ({ roles: unstubbed<Services["roles"]>("roles", { list: async () => list }) });
const settingsOf = (settings: Record<string, unknown>): Pick<Services, "sandboxSettings"> => ({
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse(settings) }),
});

// A Grok turn on OpenCode, signed in to xAI.
type XaiModels = Awaited<ReturnType<Services["openCode"]["xaiModels"]>>;
const GROK_MODELS: XaiModels = { default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }, { id: "grok-4-fast", label: "Grok 4 Fast", efforts: ["low", "high"] }] };
const openCodeServices = (overrides: Partial<Services> = {}): Services =>
    servicesWith({
        openCode: unstubbed<Services["openCode"]>("openCode", { shielded: async () => true, connected: async () => true, xaiModels: async () => GROK_MODELS }),
        ...overrides,
    });

// Each native runtime, on services it can run over.
const RUNTIMES = {
    claude: harnessServices,
    codex: codexServices,
    grok: openCodeServices,
} as const;
type RuntimeName = keyof typeof RUNTIMES;

/* THE GATES: each refuses for an ordinary state of a sandbox, and says which one. */

// The door parks work nobody waits on instead of refusing it on the first short reading, and runs it once room comes. Read
// off the turn itself: the request the plan is built from does not carry `unattended` yet at this point.
test("a background turn on a short box waits at the door and runs when memory frees up", async () => {
    let readings = 0;
    const services = harnessServices({ resources: budgetOn(() => memoryReading(10, (readings += 1) < 3 ? 8.5 : 6), { waitDeadlineMs: 60_000 }) });
    expect((await planTurn(services, turn({ unattended: true, conversationId: "ci-fix-intentic-2" }), context)).ok).toBe(true);
    expect(readings).toBeGreaterThanOrEqual(3);
});

// What an endpoint's server says of the models it serves.
type Served = Awaited<ReturnType<Services["endpointModels"]["models"]>>;
const serving = (card: Capability, models: Served): Services =>
    servicesWith({ ...cards(card), endpointModels: { models: async () => models, voices: async () => [], forget: async () => {} } });
const box = (id: string): Capability => ({ id, kind: "endpoint", config: { baseUrl: "http://127.0.0.1:8080/v1", protocol: "openai" } });
const withTranslator = { config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } } };

test.each<[string, Services, Parameters<typeof turn>[0], { code?: string; message: string }]>([
    // A sandbox with no translator at all can't be fixed by connecting anything, so it must not say "connect".
    ["Codex where the sandbox has no translator", servicesWith(), { agent: "codex" }, { code: "subscription-required", message: "translator" }],
    ["Codex with no ChatGPT sign-in", servicesWith(withTranslator), { agent: "codex" }, { code: "subscription-required", message: "ChatGPT" }],
    ["Grok with no xAI sign-in", servicesWith(), { agent: "grok" }, { message: "Grok" }],
    ["an ACP provider whose capability is gone", servicesWith(cards({ kind: "agent", id: "other-agent", config: { command: "other-agent" } })), { agent: "gemini-cli" }, { message: "gemini-cli" }],
    // An agent turn is tool calls, and a server that cannot make them drops the tools and answers with words that do nothing.
    [
        "a model whose server cannot call tools",
        serving(box("gemma"), { models: [{ id: "gemma-3-4b", label: "Gemma 3 4B", contextWindow: 131_072, helperOnly: "no-tool-calls" }], default: "gemma-3-4b" }),
        { agent: "endpoint/gemma", model: "gemma-3-4b" },
        { code: "model-helper-only", message: "cannot call tools" },
    ],
    [
        "a model that writes no text",
        serving(box("router"), { models: [{ id: "llama", label: "llama" }], others: [{ id: "d1", label: "d1 2B", produces: ["decisions"] }], default: "llama" }),
        { agent: "endpoint/router", model: "d1" },
        { code: "model-helper-only", message: "writes no text" },
    ],
    // Removed under a conversation that last ran on it (2026-11-09): the turn used to be accepted, set up, and failed
    // uncoded by the credential resolver seconds later, a crash in Attention whose Continue could only fail again.
    ["an endpoint no longer connected", servicesWith(cards()), { agent: "endpoint/anthropic-2", model: "claude-opus-5-5" }, { code: "endpoint-gone", message: "anthropic-2" }],
    // Retired on 2026-12-21: a conversation, automation or default saved on it is turned away on whatever loop it names.
    ...(["native", "claude-code", "pi"] satisfies AgentHarness[]).map(
        (harness): [string, Services, Parameters<typeof turn>[0], { code: string; message: string }] => [
            `the retired free trial (${harness})`,
            servicesWith(cards()),
            { agent: "endpoint/free-trial", harness, model: "auto" },
            { code: "trial-unavailable", message: "free trial has ended" },
        ],
    ),
])("%s is refused before anything is sent", async (_, services, input, { message, ...code }) => {
    expect(await planTurn(services, turn(input), context)).toMatchObject({ ok: false, ...code, message: expect.stringContaining(message) });
    expect(credentials).not.toHaveBeenCalled();
});

test("a harness refusal rides through with the credential resolver's own code", async () => {
    const refusal = { ok: false, code: "claude-reauth", message: "Your Claude sign-in expired." };
    credentials.mockResolvedValue(refusal);
    expect(await planTurn(servicesWith(), turn(), context)).toMatchObject(refusal);
});

// The window a model is served with decides what a turn sheds (context-trim.ts), wired through planning. The card pins the
// full harness profile, so the window alone decides (harness-profile-plan.test.ts has the rest). Under the
// loop's floor plus room to answer (harness-floors.ts) the refusal fires first: no trim rescues that window.
test("a served window decides whether a turn is refused, trimmed or sent whole", async () => {
    const plannedAt = (contextWindow: number) => {
        const card: Capability = { id: "tiny", kind: "localmodel", config: { model: "x/Llama-3.2-3B.gguf", context: "32768", profile: "strong" } };
        return planTurn(serving(card, { models: [{ id: "llama", label: "Llama", contextWindow }], default: "llama" }), turn({ agent: "endpoint/tiny", model: "llama" }), context);
    };
    expect(await plannedAt(15_000)).toMatchObject({ ok: false, code: "context-window-too-small" });

    // The base is swapped for a short one, not dropped: a turn that carried the decision without the text would reach the
    // model with an empty system prompt.
    const swapped = { spec: { contextTrim: { guidance: true, base: true }, systemPrompt: expect.stringContaining("shell") } };
    expect(await plannedAt(26_000)).toMatchObject({ ok: true, request: swapped });

    // 40k holds the loop's own base, so it keeps it; what goes is everything this product would have added.
    const trimmed = await plannedAt(40_000);
    expect(trimmed).toMatchObject({ ok: true, contextTrim: { trim: { window: 40_000, notes: true, guidance: true, base: false } } });
    expect(trimmed.ok ? [trimmed.request.spec.contextTrim, trimmed.request.spec.systemPrompt] : []).toEqual([{ guidance: true, base: false }, undefined]);

    const whole = await plannedAt(131_072);
    expect(whole.ok ? [whole.request.spec.contextTrim, whole.contextTrim] : whole).toEqual([undefined, undefined]);
});

/* WHAT A PERMITTED TURN IS HANDED. */

// Both native arms resolve a concrete model rather than trusting their runtime's default: Codex's own default can be
// rejected by a subscription, OpenCode's is a retired model id xAI rejects outright.
test.each<[RuntimeName, string | undefined, string, string]>([
    ["codex", undefined, "gpt-5.6-codex", "codex-subscription"],
    ["grok", "grok-code-fast-1", "grok-4", "xai"],
    ["grok", "grok-4-fast", "grok-4-fast", "xai"],
])("a native %s turn asking for %p runs on %s, on its provider's account", async (agent, model, ran, account) => {
    expect(await planTurn(RUNTIMES[agent](), turn({ agent, ...opt("model", model) }), context)).toMatchObject({ ok: true, account, request: { spec: { model: ran } } });
});

test("the account the credential resolver answered with becomes the turn's attribution key", async () => {
    expect(await planTurn(harnessServices(), turn(), context)).toMatchObject({ ok: true, account: "acc-1" });
});

// (2026-10-20) The translator's bench is how long a Codex rate limit lasts, which Codex never tells its client; the
// subscription turn carries it, judged by the one rule for the model it runs, so a wait known to be hours long is
// handed over at once.
test("a Codex subscription turn carries its allowance, read for the model it runs", async () => {
    const cooling = { until: 1_800_000_000, reason: "429" };
    const services = codexServices({
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({ codex: [{ name: "sub", label: "sub", cooling }], grok: [], kimi: [], gemini: [] }),
        }),
    });
    // A person's own message, which goes whatever the records say: one the sandbox starts is held at the door (spent-door.ts).
    const { credential } = await planned(services, turn({ agent: "codex", speaker: { kind: "person", email: "owner@example.com" } }));
    expect(credential.kind === "codex-endpoint" ? await credential.allowance?.capacity?.() : undefined).toEqual({
        kind: "spent",
        accounts: 1,
        reopensAt: 1_800_000_000,
        pool: undefined,
    });
});

// Mistral refuses a whole request over an effort its model does not take, and Codex sends whichever the chat was left on.
test.each<[string, string, string | undefined]>([
    ["mistral-small-2603", "high", "high"],
    ["mistral-small-2603", "medium", undefined],
    ["ministral-8b-2512", "high", undefined],
])("Codex on Mistral's %s, asked for %s, sends %p", async (model, effort, sent) => {
    const card: Capability = { id: "mistral", kind: "endpoint", config: { baseUrl: "https://api.mistral.ai/v1", protocol: "openai", apiKey: "fixture" } };
    const models: Served = { models: [{ id: "mistral-small-2603", label: "Small", efforts: ["high"] }, { id: "ministral-8b-2512", label: "Ministral" }], default: "mistral-small-2603" };
    const asked: TurnContext = { ...context, base: { ...base, spec: { ...base.spec, effort } } };
    const { spec } = await planned(codexServices({ ...cards(card), endpointModels: serving(card, models).endpointModels }), turn({ agent: "endpoint/mistral", harness: "codex", model }), asked);
    expect(spec.effort).toBe(sent);
});

// A turn nobody started acts as no one, so it reaches none of the sandbox's signed-in accounts. Denying the skills is
// half the answer: the skill files stay on disk still naming the account, so an unexplained denial reads as a broken login
// and sends the turn looking for a way around it.
test("an unattended turn reaches no signed-in account and is told which; one somebody started keeps them", async () => {
    const services = harnessServices(cards({ id: "npmjs", kind: "browser", config: { platform: "npmjs" } }));
    const TOLD = "signed-in accounts are not loaded into it: `npmjs`";
    const alone = await planTurn(services, turn({ unattended: true, conversationId: "ci-fix-intentic-1" }), context);
    expect(alone).toMatchObject({ request: { policy: { disallowedTools: expect.arrayContaining(["Skill(npmjs)"]) } } });
    expect(wire(alone)).toContain(TOLD);
    const started = await planTurn(services, turn({ conversationId: "chat-1" }), context);
    expect(started.ok ? (started.request.policy.disallowedTools ?? []) : started).not.toContain("Skill(npmjs)");
    expect(wire(started)).not.toContain(TOLD);
});

// Native runtimes reach the browser through the daemon's routers, mounted on the turn's lease, and are told of it by the
// name their own tool list gives it (2026-10-25: OpenCode turns held the accounts' browser and were told nothing).
test.each<[RuntimeName, string]>([
    ["codex", "mcp__browser__browser_navigate"],
    ["grok", `${openCodeMounts("reddit-conversation", []).prefix}browser_browser_navigate`],
])("a native %s turn gets the connected browser granted to its role, and no other account", async (agent, tool) => {
    const reddit = { id: "reddit-radarsuspam", kind: "browser", config: { platform: "reddit" } } as const;
    const routed = { name: "browser", url: "http://127.0.0.1:1/mcp/browser", token: "conversation-bearer", timeoutMs: 120_000 };
    browserServers.mockResolvedValue({
        servers: [routed],
        accounts: { [reddit.id]: "identity" },
        ports: { identity: 41_111 },
        passkeys: { identity: "/state/identity/passkeys.json" },
    });
    const services = RUNTIMES[agent]({ ...cards(reddit, { ...reddit, id: "reddit-other" }), ...rolesOf({ id: "reddit-writer", capabilities: [reddit.id] }) });
    const { tools, spec } = await planned(services, turn({ agent, actsAs: "reddit-writer", conversationId: "reddit-conversation" }));
    expect(browserServers.mock.calls[0]?.[0]).toEqual([reddit]);
    expect(browserServers.mock.calls[0]?.[4]).toBe("reddit-conversation");
    expect(tools.remote?.filter((mounted) => mounted.name === "browser")).toEqual([routed]);
    expect([tools.browserPorts, tools.browserPasskeys]).toEqual([{ identity: 41_111 }, { identity: "/state/identity/passkeys.json" }]);
    expect(spec.systemAppend).toContain(`\`${tool}\``);
});

/* WHICH ACCOUNT A CONVERSATION'S TURN RUNS ON. */

const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };

// A conversation three turns in on `on`, over these Claude accounts; every move of it lands in `moves`, and what its live
// run says in `notes`.
const conversationOn = (on: string | undefined, accounts: readonly string[], over: Partial<Services> = {}, turns = 3) => {
    const moves: string[] = [];
    const notes: TranscriptRow[] = [];
    const services = harnessServices({
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => conversationAfter(turns, { profile: { provider: "claude", harness: "native", ...opt("account", on) } }),
            switchAccount: async (_id: string, account: string) => {
                moves.push(account);
                return undefined;
            },
        }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => accounts.map((id, at) => ({ id, label: `${id}@example.com`, connectedAt: at })) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => Object.fromEntries(accounts.map((id) => [id, roomy])) }),
        ...over,
    });
    const run = unstubbed<LiveRun>("run", { done: false, expired: () => false, note: (row: TranscriptRow) => void notes.push(row) });
    services.conversations.holdings(RUNS).hold("conv", "conv", run);
    const plan = (input: Parameters<typeof turn>[0] = {}, turnContext = context) => planTurn(services, turn({ conversationId: "conv", ...input }), turnContext);
    return { services, moves, notes, plan };
};

// THE FAILURE THIS PREVENTS: an app-composed turn (the land-conflict errand) names no account, so the resolver re-picked
// one by headroom mid-conversation, and an account sitting idle BECAUSE it is refusing reads there as the emptiest: the
// turn moved onto a seat the same conversation had already been refused by, retiring its warm session to get there.
test.each<[string, number, string | undefined, string | undefined, string | undefined]>([
    ["naming no account runs on the one its conversation last ran on", 3, "ran-it", undefined, "ran-it"],
    ["naming an account runs there, over the conversation's", 3, "ran-it", "picked", "picked"],
    ["of a conversation that never ran leaves the account to the resolver's pick", 0, undefined, undefined, undefined],
])("a turn %s", async (_, turns, ran, named, account) => {
    await conversationOn(ran, [], {}, turns).plan(opt("account", named));
    expect(credentialAccount()).toBe(account);
});

// An organisation that turns an account's Claude Code off leaves it signing in fine and showing full headroom, so a
// conversation remembering it would be sent back to it turn after turn, refused each time.
describe("a conversation whose account can no longer serve it", () => {
    const REASON = "Your organization has disabled Claude Code.";
    const seatless = (spare: boolean) =>
        conversationOn("seatless", ["seatless", ...(spare ? ["spare"] : [])], {
            claudeSeats: memorySeats({ seatless: { at: 0, reason: REASON } }),
            // The refused seat reads emptiest, as a seat nothing ran on does.
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ seatless: { ...roomy, groups: [] }, ...(spare ? { spare: roomy } : {}) }) }),
        });

    // Said on the turn's own run (2026-10-28: only logged, the chat found itself on another account with nothing said).
    // Naming the account the conversation already runs on names nothing new: a Continue, a held turn's re-run, a composer
    // still holding its pick went back to the refused account while another had room.
    test.each([undefined, "seatless"])("moves its turn to a ready account and says why, the turn naming %p", async (named) => {
        const at = seatless(true);
        await at.plan(opt("account", named));
        expect([credentialAccount(), at.moves]).toEqual(["spare", ["spare"]]);
        expect(at.notes).toEqual([accountMovedRow({ why: "refused", from: "seatless@example.com", to: "spare@example.com", said: REASON })]);
    });

    // THE FAILURE THIS PREVENTS: turns kept off the marked account meant none ran there to lift the mark, so a user with
    // one account stayed held after their admin turned access back on. A person's own turn is tried there: an answer lifts
    // the mark, and a refusal spends nothing.
    test.each([undefined, "seatless"])("with no other to serve it, tries a person's turn on it, the turn naming %p", async (named) => {
        const at = seatless(false);
        await at.plan({ speaker: { kind: "person", email: "owner@example.com" }, ...opt("account", named) });
        expect([credentialAccount(), at.moves]).toEqual(["seatless", []]);
    });

    test("with no other to serve it, holds a turn the sandbox started for the provider's reason, before anything spawns", async () => {
        const at = seatless(false);
        expect(await at.plan({})).toMatchObject({ ok: false, code: "claude-not-entitled", account: "seatless", message: expect.stringContaining(REASON) });
        expect(credentials).not.toHaveBeenCalled();
    });
});

// The records can be wrong about a spent allowance (a limit reset claimed, a plan upgraded), and a turn moved off before
// anything was sent never proves them wrong. THE FAILURE THIS PREVENTS: a pick of the account the conversation already
// ran on read as "nothing new", so every press after a limit reset went to another account (2026-11-12).
test.each<[string, Parameters<typeof turn>[0], string]>([
    ["moves a turn nobody picked an account for", {}, "spare"],
    ["runs a person's hand pick whatever the records say", { account: "home", accountPicked: true }, "home"],
    ["moves a pick the sandbox carries into a turn it started by itself", { account: "home", accountPicked: true, resume: "restart" }, "spare"],
])("a conversation on an account the records call spent %s", async (_, input, account) => {
    const spent: ProviderRefusal = { at: Date.now(), kind: "limit", message: "You've hit your session limit", account: "home" };
    const at = conversationOn("home", ["home", "spare"], {
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: [spent] }) }),
    });
    await at.plan({ speaker: { kind: "person", email: "owner@example.com" }, ...input });
    expect(credentialAccount()).toBe(account);
    expect(at.moves).toEqual(account === "home" ? [] : ["spare"]);
    expect(at.notes.map((row) => row.noticeCode)).toEqual(account === "home" ? [] : [expect.objectContaining({ params: expect.objectContaining({ why: "spent" }) })]);
});

// A person the owner held to some AI accounts (Access ▸ People) spends only those, whoever started the conversation and
// whatever the runtime's own picker would choose: the account is decided at planning, before any arm resolves one.
describe("a conversation working for someone held to some AI accounts", () => {
    const heldToTeam = (remembered?: string) =>
        conversationOn(remembered, ["owners", "team"], { accountReach: async () => ({ kind: "some", lists: [new Set(["claude:team"])], who: ["bob@example.com"] }) });

    test("refuses an account the turn names outside their list before anything spawns, leaving what an earlier turn armed", async () => {
        const at = heldToTeam();
        const withChildren: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };
        expect((await at.plan({ account: "team" }, withChildren)).ok).toBe(true);
        credentials.mockClear();
        expect(await at.plan({ account: "owners" }, withChildren)).toMatchObject({ ok: false, code: "account-not-allowed", account: "owners", message: expect.stringContaining("team@example.com") });
        expect(credentials).not.toHaveBeenCalled();
        expect(supervisorFor(at.services.conversations, "conv")).toBe(withChildren.children);
    });

    test.each([["owners", ["team"]], [undefined, []]] as const)("runs on theirs where the conversation remembers %p", async (remembered, moves) => {
        const at = heldToTeam(remembered);
        await at.plan();
        expect([credentialAccount(), at.moves]).toEqual(["team", [...moves]]);
    });
});

// An account a conversation keeps off (access/avoided-accounts.ts) is a preference: its turns go elsewhere, a person who
// picks it by hand runs on it, and with nothing else left the turn says so rather than spend it.
describe("a conversation that keeps off an account", () => {
    const keepingOffOnes = (remembered: string | undefined, ...avoided: readonly string[]) =>
        conversationOn(remembered, ["owners", "team"], { accountReach: async () => ({ kind: "some", lists: [], who: [], avoided: new Set(avoided.map((id) => `claude:${id}`)) }) });

    test.each([
        ["remembers it", "owners", {}, ["team"]],
        ["was handed it by the sandbox", "team", { account: "owners" }, ["team"]],
        ["names no account", undefined, {}, []],
    ] as const)("runs elsewhere where it %s", async (_name, remembered, input, moves) => {
        const at = keepingOffOnes(remembered, "owners");
        await at.plan(input);
        expect([credentialAccount(), at.moves]).toEqual(["team", [...moves]]);
        expect(at.notes.map((row) => row.noticeCode)).toEqual(moves.map(() => expect.objectContaining({ params: expect.objectContaining({ why: "avoided" }) })));
    });

    test("runs on it where a person picked it for this turn", async () => {
        const at = keepingOffOnes("team", "owners");
        await at.plan({ account: "owners", accountPicked: true, speaker: { kind: "person", email: "owner@example.com" } });
        expect([credentialAccount(), at.moves]).toEqual(["owners", []]);
    });

    test("refuses, naming them, where it keeps off every one", async () => {
        const at = keepingOffOnes("owners", "owners", "team");
        expect(await at.plan()).toMatchObject({ ok: false, code: "account-not-allowed", message: expect.stringMatching(/keeps off every Claude Code account.*owners@example.com.*team@example.com/u) });
    });
});

/* WHAT THE RUNTIME'S DECLARED RECORD TAKES OFF THE REQUEST. */

// The route already folds the turn's posture into the request before an arm is picked, so this edits context, not the
// turn.
const asking = (spec: Partial<TurnSpec>, policy: Partial<TurnPolicy> = {}): TurnContext => ({
    ...context,
    base: { ...base, spec: { ...base.spec, ...spec }, policy: { ...base.policy, ...policy } },
});

// Fast speed passes two gates: the runtime's declared capability, and the route (below).
test.each<[RuntimeName, { effort?: string; fast?: true; permissionMode: "default" | "plan" }]>([
    ["claude", { effort: "high", fast: true, permissionMode: "default" }],
    ["codex", { effort: "high", fast: true, permissionMode: "default" }],
    ["grok", { effort: "high", permissionMode: "default" }],
    ["grok", { effort: "high", permissionMode: "plan" }],
])("a %s turn asked for high effort, fast speed and a mode is handed %j", async (agent, handed) => {
    const { spec, policy } = await planned(
        RUNTIMES[agent](),
        turn({ agent, ...(agent === "grok" ? { model: "grok-4-fast" } : {}) }),
        asking({ effort: "high", fast: true }, { permissionMode: handed.permissionMode }),
    );
    expect({ effort: spec.effort, fast: spec.fast, permissionMode: policy.permissionMode }).toEqual({ fast: undefined, ...handed } as never);
});

// A codex/grok/endpoint turn riding the Claude Code harness inherits its record, which the harness refuses fast mode for on
// a non-Anthropic endpoint.
test("fast speed is withheld from a routed turn, whose endpoint the harness would refuse", async () => {
    const endpoint = { baseUrl: "http://127.0.0.1:8788", authToken: "local", model: "gpt-5.6-codex" };
    credentials.mockResolvedValue({ ok: true, credentials: { endpoint, account: "sub" } });
    const request = await planned(harnessServices(), turn({ agent: "codex", harness: "claude-code" }), asking({ fast: true }));
    expect(request.credential).toEqual({ kind: "routed", baseUrl: endpoint.baseUrl, authToken: "local" });
    expect(request.spec.fast).toBeUndefined();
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
/* THE JS EXECUTION BACKEND: planned with the request, only where the runtime hosts it. */

test("a Claude turn carries the JS backend's plan, the turn tree, spawn beside its shell", async () => {
    expect((await planned(harnessServices())).tools.jsExecution).toMatchObject({
        cwd: ROOT,
        // An unfenced card with a shell also reads the daemon's records (js-runtime.ts), never writes them.
        readRoots: [ROOT, tmpdir(), ...RECORD_READ_ROOTS],
        writeRoots: [ROOT],
        allowSpawn: true,
    });
});

test.each<RuntimeName>(["codex", "grok"])("a native %s turn is handed it as the `code` server on its remote list", async (agent) => {
    const { tools } = await planned(RUNTIMES[agent](), turn({ agent }));
    expect(tools.jsExecution).toMatchObject({ allowSpawn: true });
    expect(tools.remote?.map((tool) => tool.name)).toContain("code");
});

// Code-only and shell-only are independent switches: turning off shell still mounts the JS backend, and turning off code
// still keeps Bash. Each card's shelves are its access: the ceiling an access profile listing it holds the turn to.
test("a card's access decides each backend on its own: code-only, and shell-only, both plan exactly what they say", async () => {
    const ceilings: Record<string, ToolCeiling> = { "code-only": { shell: false }, "shell-only": { code: false } };
    const services = harnessServices({
        ...rolesOf({ id: "code-only", capabilities: [] }, { id: "shell-only", capabilities: [] }),
        toolCeiling: async (_conversation, _people, _services, role) => ceilings[role?.id ?? ""],
    });
    const codeOnly = await planned(services, turn({ actsAs: "code-only" }));
    expect(codeOnly.tools.jsExecution).toMatchObject({ allowSpawn: false });
    expect(codeOnly.policy.disallowedTools).toContain("Bash");
    const shellOnly = await planned(services, turn({ actsAs: "shell-only" }));
    expect(shellOnly.tools.jsExecution).toBeUndefined();
    expect(shellOnly.policy.disallowedTools ?? []).not.toContain("Bash");
});

// A runtime that can't enter the turn's mount namespace is only cwd'd into its worktree, so an absolute /work path would
// otherwise reach the shared checkout; the note keeps it inside its own branch, in full once then as compact reminders.
test("a cwd-isolated runtime gets one worktree explanation, then compact reminders; a namespaced one is told its root is its own, once", async () => {
    const WORKTREE = `${HISTORY_ROOT}/worktrees/abc/work`;
    const told = async (agent: RuntimeName, sessionId?: string) =>
        wire(
            await planTurn(RUNTIMES[agent](), turn({ agent }), {
                ...context,
                localCwd: WORKTREE,
                effectiveCwd: WORKTREE,
                base: { ...base, spec: { ...base.spec, ...opt("sessionId", sessionId) } },
            }),
        );
    // OpenCode has no spawn seam of ours, so it stays on the cwd side.
    expect(await told("grok")).toContain(WORKTREE);
    const reminded = await told("grok", "session-1");
    expect(reminded).toContain(ROOT);
    expect(reminded).not.toContain(WORKTREE);

    // Its root IS its worktree (a bind mount), so the note says the shared checkout is not on this filesystem: on
    // 2026-11-11 a task told to repair `/work/<repo>/.git` rewrote its own checkout's pointer instead.
    for (const agent of ["claude", "codex"] as const) {
        expect(await told(agent)).toContain(ownCheckoutNote(ROOT, false).text);
    }
    expect(await told("claude", "session-1")).not.toContain(WORKTREE_NOTE_HEADER);
});

// A turn on Codex, Grok or Gemini could silently run without the owner's system prompt, with nothing on screen saying so.
// `refs/` and `public/` must reach a runtime with no other way to learn them; the Claude Code loop composes them itself and
// must not be told twice.
test.each<[RuntimeName, unknown]>([
    ["claude", undefined],
    ["codex", expect.stringContaining("`refs/`")],
    ["grok", expect.stringContaining("`refs/`")],
])("a %s turn is handed the owner's prompt in place of its own, and otherwise the workspace's conventions once", async (agent, conventions) => {
    const custom = await planned(RUNTIMES[agent](settingsOf({ systemPromptMode: "custom", systemPrompt: "You write release notes." })), turn({ agent }));
    expect(custom.spec.systemPrompt).toBe("You write release notes.");
    expect((await planned(RUNTIMES[agent](), turn({ agent }))).spec.systemAppend).toEqual(conventions as string);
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
