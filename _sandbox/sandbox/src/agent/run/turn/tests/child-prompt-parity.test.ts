import { experimentArm } from "@intentic/agent-context/experiments";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { conversationAfter } from "../../../../conversations/registry/agents-store.testing.js";
import { opt } from "../../../../opt.js";
import { GUIDANCE_HEADER, guidanceParagraphs } from "../../../prompt/guidance.js";
import { harnessGuidance, harnessGuidanceFacts, promptInputOf, type PromptRequest, terminalMounted } from "../../../prompt/system-prompt.js";
import type { AgentRequest } from "../../../providers/agent-request.js";
import type { TurnContext } from "../../../providers/adapter.js";
import * as harnessCredentialsOriginal from "../../../providers/harness-credentials.js";
import { EXPERIMENTS } from "../../decide/experiments.js";
import { planTurn } from "../turn-plan.js";
import { context, harnessServices, turn } from "../turn-plan.testing.js";

/* A SPAWNED CHILD READS THE SYSTEM PROMPT ITS PARENT CACHED, and a conversation keeps one system prompt while what moves
   between its turns moves.

   The provider caches a request's prefix: its tools, its system prompt, then its messages. A child composing another
   system prompt than its parent's pays to write the whole of it again, and so does each of its siblings; a turn whose
   system prompt moved with who is watching or which of the owner's machines is online rewrites its conversation.
   Modelled on sagent's agent/cache_test.py (refs/sagent b09403db): requests checked against each other, not one by one.

   What a child's system prompt still differs in from its parent's, each for a real reason (and each test below sets it
   aside by name, never by a looser comparison):
   - The tools it is not offered (harness-servers.ts spawnedTurn): the `watch` server, whose name the waiting paragraph
     says, and the page tools, whose paragraph is left out. A watch wakes a conversation after its turn and a page is drawn
     for someone at the chat; a child has neither. Their loaded schemas stay out of the tool list too where the hot set
     does not defer them, so a child on the `all` arm misses its parent's prefix at the tools already.
   - The role, where it differs: a parent wearing no card hands a child none (child-spec.ts wearingParent), and being
     unwatched a child then wears No accounts, so the accounts' browser is not described to it. Every turn here wears the
     same card, the default for a person's own conversation, so the role adds nothing.
   What it is told in place of the paragraphs written for a person (who answers its question card, that its brief is its
   parent's words) rides its brief's note (subagents/starting/child-preamble.ts), not this block. */

const credentials = jest.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>();
jest.mock("../../../providers/harness-credentials.js", async () => ({
    ...harnessCredentialsOriginal,
    resolveHarnessCredentials: (...args: unknown[]) => credentials(...args),
}));
const browserServers = jest.fn();
jest.mock("../../../../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

beforeEach(() => {
    credentials.mockReset();
    credentials.mockResolvedValue({ ok: true, credentials: { oauthToken: "***", account: "acc-1" } });
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

// Every prompt experiment measuring, each holding half the conversations out, as the defaults do.
const SETTINGS = SandboxSettingsSchema.parse({
    stableSystemPrompt: true,
    stableSystemPromptHoldout: 0.5,
    guidanceOnDemand: true,
    guidanceOnDemandHoldout: 0.5,
    toolSearch: true,
    toolHotSet: true,
    toolHotSetHoldout: 0.5,
});

const LEAD = "lead-c";
const DRAWN = [EXPERIMENTS.stablePrompt, EXPERIMENTS.guidanceOnDemand, EXPERIMENTS.toolHotSet] as const;
const armsOf = (id: string): boolean[] => DRAWN.map((experiment) => experimentArm(experiment.salt, id, 0.5));

// A child whose own id draws the other arm of every experiment its parent's draws, so a child drawing for itself could
// not compose its parent's prompt by luck.
const KID =
    Array.from({ length: 256 }, (_, index) => `kid-${index}`).find((id) => armsOf(id).every((arm, index) => arm !== armsOf(LEAD)[index])) ??
    "no child id draws against the lead";

const agents = (): Services["agents"] =>
    unstubbed<Services["agents"]>("agents", {
        entry: (id) =>
            id === LEAD
                ? conversationAfter(4, { id: LEAD, identity: { startedBy: "ada@example.com" } })
                : id === KID
                  ? conversationAfter(0, { id: KID, identity: { startedBy: `agent:${LEAD}` } })
                  : undefined,
    });

const services = (overrides: Partial<Services> = {}): Services =>
    harnessServices({
        agents: agents(),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SETTINGS }),
        ...overrides,
    });

// A turn as stream-agent.ts hands it to the plan: a child's spec carries how deep it was spawned.
const turnContext = (conversationId: string, spawnDepth?: number): TurnContext => ({
    ...context,
    base: { ...context.base, spec: { ...context.base.spec, conversationId, ...opt("spawnDepth", spawnDepth) } },
});

const planned = async (input: RoutedAgentTurn, at: TurnContext, overrides: Partial<Services> = {}): Promise<AgentRequest> => {
    const plan = await planTurn(services(overrides), input, at);
    if (!plan.ok) {
        throw new Error(`the turn was refused: ${plan.code}`);
    }
    return plan.request;
};

// The system prompt as the Claude Code loop sends it, past the base: the base is Claude Code's own preset cut for the
// model (intentic-prompt.ts), the same text for every turn on one model.
const systemOf = (request: PromptRequest): string => harnessGuidance(promptInputOf(request, terminalMounted(true))).join("\n\n");

const lead = (): Promise<AgentRequest> => planned(turn({ conversationId: LEAD }), turnContext(LEAD));
const child = (): Promise<AgentRequest> => planned(turn({ conversationId: KID, unattended: true }), turnContext(KID, 1));

test("a child composes its parent's system prompt byte for byte, but for the tools it is not offered", async () => {
    expect(armsOf(KID)).toEqual(armsOf(LEAD).map((arm) => !arm));
    const [parent, kid] = await Promise.all([lead(), child()]);

    // The arms are its parent's, drawn for the tree rather than for its own id (turn-premise.ts armKeyOf).
    const arms = (request: AgentRequest) => [request.spec.stablePrompt, request.spec.guidanceOnDemand, request.policy.toolSearch];
    expect(arms(kid)).toEqual(arms(parent));

    // The real differences, and only those: what it was not offered.
    expect(parent.tools.watch).toBeUndefined();
    expect(kid.tools.watch).toBe(false);
    expect(Object.keys(parent.tools)).toContain("pages");
    expect(Object.keys(kid.tools)).not.toContain("pages");

    // Given its parent's mounts, it composes its parent's prompt exactly: nothing else in it is a child's own.
    const { watch: _withheld, ...kidTools } = kid.tools;
    const asParent: PromptRequest = { ...kid, tools: { ...kidTools, ...opt("watch", parent.tools.watch), ...opt("pages", parent.tools.pages) } };
    expect(systemOf(asParent)).toBe(systemOf(parent));
    expect(systemOf(kid)).not.toBe(systemOf(parent));

    // Which paragraphs those mounts move, so a new difference cannot hide among them.
    const paragraphs = (request: PromptRequest): ReadonlyMap<string, string> => {
        const input = promptInputOf(request, terminalMounted(true));
        return new Map(guidanceParagraphs(harnessGuidanceFacts(input), input.stable).map(({ id, text }) => [id, text]));
    };
    const ofParent = paragraphs(parent);
    const ofKid = paragraphs(kid);
    const moved = [...new Set([...ofParent.keys(), ...ofKid.keys()])].filter((id) => ofParent.get(id) !== ofKid.get(id));
    expect(moved).toEqual(["pages", "waiting"]);
    expect(ofParent.get("waiting")).toContain("`mcp__watch__start`");
    expect(ofKid.get("waiting")).not.toContain("mcp__watch__");

    // The paragraphs written for a person stay in both; who they mean to a child is its brief's note. (`instructions
    // propose` rides the turn's own message now, remember-note.ts, not the system prompt.)
    for (const said of ["clickable card in the chat", "agents redirect"]) {
        expect(systemOf(kid)).toContain(said);
    }
    expect(systemOf(kid)).not.toContain("The conversation that spawned you");
});

test("a child's siblings compose one system prompt between them, whatever their own ids draw", async () => {
    const sibling = `${KID}-sibling`;
    const family = unstubbed<Services["agents"]>("agents", {
        entry: (asked) => (asked === LEAD ? conversationAfter(4, { id: LEAD }) : conversationAfter(0, { id: asked, identity: { startedBy: `agent:${LEAD}` } })),
    });
    const kid = await planned(turn({ conversationId: KID, unattended: true }), turnContext(KID, 1), { agents: family });
    const other = await planned(turn({ conversationId: sibling, unattended: true }), turnContext(sibling, 1), { agents: family });
    expect(systemOf(other)).toBe(systemOf(kid));
    expect(systemOf(kid).startsWith(GUIDANCE_HEADER)).toBe(true);
});

/* CONSECUTIVE TURNS OF ONE CONVERSATION, what moves between them moving: who is watching, the owner's night, their
   go-ahead, which of their computers and browsers is online, whether this sandbox is full. Under the stable arm each rides
   the turn's message (guidance.ts surroundingsText) and the system prompt never moves; the holdout is checked beside it,
   so the invariant cannot pass because none of these reached the prompt at all. */

const ROG = { ids: ["rog"] };
const ROUNDS: readonly ((request: PromptRequest) => PromptRequest)[] = [
    (request) => request,
    (request) => ({ ...request, tools: { ...request.tools, hostDevices: ROG } }),
    (request) => ({ ...request, tools: { ...request.tools, hostDevices: { ids: ["rog", "z440"] }, ownBrowsers: { browsers: [], unlisted: ["chrome"] } } }),
    (request) => ({ ...request, tools: { ...request.tools, fleetPressure: { roomy: ["omen"] } } }),
    (request) => ({ ...request, policy: { ...request.policy, unattended: true } }),
    (request) => ({ ...request, policy: { ...request.policy, unattended: true, night: { questions: "decide", until: "07:00" } } }),
    (request) => ({ ...request, policy: { ...request.policy, proceed: true } }),
    (request) => ({ ...request, tools: { ...request.tools, hostDevices: undefined, ownBrowsers: undefined, fleetPressure: undefined } }),
];

test.each([
    ["the stable arm keeps one system prompt", true, 1],
    ["the holdout moves it with them", false, ROUNDS.length - 1],
] as const)("over turns whose devices, browsers, watchers and fleet change, %s", async (_case, stable, prompts) => {
    const parent = await lead();
    const request: PromptRequest = { ...parent, spec: { ...parent.spec, stablePrompt: stable } };
    const systems = ROUNDS.map((round) => systemOf(round(request)));
    expect(new Set(systems).size).toBe(prompts);
});
