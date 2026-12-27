import { estimateTokens } from "@intentic/base/format";
import type { ResponsesRequest } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { Services } from "../../../composition.js";
import { testConfig } from "../../../env.config.testing.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import type { AgentExecutionContext } from "../../../workload/agent-execution.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import { sdkToolListing } from "../../run/harness/sdk-tool-listing.js";
import { harnessServices, context as planContext } from "../../run/turn/turn-plan.testing.js";
import { planTurn } from "../../run/turn/turn-plan.js";
import { builtListingIn, listedIn } from "../../tools/dialect/listing-dialect.js";
import type { TurnMounts } from "../../tools/turn-mounts.js";
import { composeWirePrompt } from "../turn-preamble.js";

/* ONE ENDPOINT TURN'S OPENING REQUEST, BY LOOP AND PROFILE (2026-12-05).

   What harness-floors.ts was measured from, shared by the two suites that hold it: opening-request-budget.test.ts plans
   each turn without a CLI and measures the sandbox's own share of it (what it composes and the daemon tools it mounts),
   and e2e/opening-request-wire.e2e.test.ts runs the same plan on the real CLI against a scripted endpoint and measures
   what reached the wire. The loop's own share (its preset, its built-in tools, its reminders) is the difference, kept
   below per loop and profile so the suite without a CLI can add it back, and checked by the wire suite on every run.

   A fresh sandbox: one endpoint card on this machine (its address alone would make it lean; its card's `harness` pins
   the profile measured), no other card, default settings, a conversation with a supervisor (so the subagent tools mount
   as they do for a person's turn), and a working tree with nothing to say. The model's server declares a window no
   profile trims a turn for (context-trim.ts), so what is measured is the whole fixed cost the floors stand for: on a
   smaller window a turn sheds guidance from it, never adds. */

/** The loops an endpoint turn runs on (agent-catalog.ts ENDPOINT_LOOPS) that a suite can drive; Muse has no driver yet. */
export const OPENING_LOOPS = ["claude-code", "opencode", "pi", "codex"] as const;
export type OpeningLoop = (typeof OPENING_LOOPS)[number];

const OPENING_MODEL = "qwen3:30b";
const OPENING_WINDOW = 131_072;

/** The design's budget for a profile's opening request, in tokens (contract models/harness/harness-profile.ts); strong has none. */
export const openingBudget = (profile: HarnessProfile): number | undefined => HARNESS_PROFILE_SETTINGS[profile].promptBudgetTokens;

/** The endpoint card a turn is measured on, its profile pinned on the card. */
export const openingCard = (baseUrl: string, profile: HarnessProfile, apiKey: string): Capability => ({
    id: "bench",
    kind: "endpoint",
    config: { baseUrl, protocol: "openai", apiKey, harness: JSON.stringify({ profile }) },
});

/**
 * The servers a published image adds from outside programs, which neither suite can run: the credential-free browser
 * (34 tools, @playwright/mcp's own list), the sandbox's desktop (8), and the network (9) and pipelines (1) extensions'
 * backends. Tokens at the o200k estimate's rate for tool definitions (0.24 a character, measured over the wire suite's
 * requests) of what this daemon's tool-schema ledger recorded for each (historyRoot/logs/tool-schemas.jsonl,
 * 2026-12-05): 30,753 + 6,696 + 8,514 + 491 characters.
 */
const OUTSIDE_SERVERS_TOKENS = 11_150;

/** What those servers add to a turn: nothing on lean (its role shuts their shelves), nothing behind Claude Code's tool search. */
export const outsideServers = (loop: OpeningLoop, profile: HarnessProfile): number =>
    profile === "lean" || (loop === "claude-code" && profile === "strong") ? 0 : OUTSIDE_SERVERS_TOKENS;

/**
 * The loop's own share of the opening request, in tokens: what reached the wire less the sandbox's share
 * (daemonShare). The wire suite measured these on 2026-12-05 with Claude Code 2.1.337, OpenCode 2.4.5, Pi 1.7.0 and
 * Codex 0.174.0. It remeasured Claude Code strong and standard on 2026-12-15 with 2.1.346 after the guidance cleanup, and OpenCode
 * strong and standard on 2026-12-18 with 2.6.3, whose own prompt and tools grew by some 3,000 tokens.
 */
export const LOOP_OWN = {
    "claude-code": { strong: 5_089, standard: 13_339, lean: 3_737 },
    opencode: { strong: 10_207, standard: 10_268, lean: 2_840 },
    pi: { strong: 621, standard: 621, lean: 590 },
    codex: { strong: 5_002, standard: 5_866, lean: 3_175 },
} as const satisfies { readonly [L in OpeningLoop]: { readonly [P in HarnessProfile]: number } };

/** A turn's opening request as a published image sends it: the sandbox's share, the loop's own, the outside programs' servers. */
export const projectedOpening = (loop: OpeningLoop, profile: HarnessProfile, share: OpeningShare): number =>
    share.composed + share.tools + LOOP_OWN[loop][profile] + outsideServers(loop, profile);

/**
 * The loops whose standard turn is over the design's budget, as measured: nothing standard mounts is cut by this
 * suite, since what standard carries is the profile's to decide (docs/ops/provider-conformance.md names what fills
 * each). Each is held at its floor meanwhile; a loop that comes under is struck off here and held to the budget.
 */
export const STANDARD_OVER: ReadonlySet<OpeningLoop> = new Set<OpeningLoop>(["claude-code", "opencode", "pi", "codex"]);

/** How far the wire may stray from the sandbox's share plus the loop's own before the latter is measured again. */
export const loopOwnTolerance = (total: number): number => Math.max(300, Math.round(total * 0.05));

/** A fresh sandbox's services around one endpoint card, on the turn-plan fixture; `own` holds the loops and what they run on. */
export const openingServices = (card: Capability, mounts: TurnMounts, own: Partial<Services>): Services =>
    harnessServices({
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [card],
            get: async (id: string) => (id === card.id ? card : undefined),
        }),
        endpointModels: {
            models: async () => ({ models: [{ id: OPENING_MODEL, label: "Qwen3 30B", contextWindow: OPENING_WINDOW }], default: OPENING_MODEL }),
            voices: async () => [],
            forget: async () => {},
        },
        turnMounts: mounts,
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        runnerParent: {},
        // No runner, so the translator it reaches is its own.
        parentModels: { baseUrlFor: async () => undefined, route: async () => new Response(null, { status: 404 }) },
        parentAccess: { commandFor: async () => undefined, route: async () => new Response(null, { status: 404 }) },
        parentEndpoints: async () => [],
        // Each loop's arm resolves the endpoint's route; the translator stands in front of an OpenAI endpoint on Claude Code.
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        minted: unstubbed<Services["minted"]>("minted", { zai: unstubbed("zai", { store: unstubbed("store", { credentials: async () => [] }) }) }),
        piVersion: async () => "1.7.0",
        wakeLocalModel: async () => true,
        codexThreadExists: async () => false,
        ...own,
    });

export interface OpeningTurn {
    readonly profile: HarnessProfile;
    readonly loop: OpeningLoop;
    readonly cwd: string;
    readonly execution: AgentExecutionContext;
}

/** The marker a turn's prompt carries, which tells its requests apart on a model every turn shares. */
export const openingMarker = ({ profile, loop }: Pick<OpeningTurn, "profile" | "loop">): string => `OPENING-${profile}-${loop}`;

/** Plans the turn as the daemon does, and runs the plan: its loop is handed the request it would start. */
export const runOpening = async (services: Services, turn: OpeningTurn): Promise<readonly AgentEvent[]> => {
    const conversationId = `opening-${turn.profile}-${turn.loop}`;
    const prompt = `${openingMarker(turn)}: say done`;
    const input: ConversationTurn = { prompt, agent: "endpoint/bench", harness: turn.loop, model: OPENING_MODEL, conversationId };
    const plan = await planTurn(services, input, {
        ...planContext,
        // A person's conversation: a supervisor for its children and its scripted fan-outs, which nothing here calls.
        children: unstubbed("children", {}),
        workflows: unstubbed("workflows", {}),
        localCwd: turn.cwd,
        effectiveCwd: turn.cwd,
        base: { ...planContext.base, execution: turn.execution, spec: { prompt, cwd: turn.cwd, conversationId } },
    });
    if (!plan.ok) {
        throw new Error(`the ${turn.profile} turn on ${turn.loop} was refused: ${plan.message}`);
    }
    const events: AgentEvent[] = [];
    for await (const event of plan.run(plan.request.spec)) {
        events.push(event);
    }
    return events;
};

const ListedSchema = z.object({ tools: z.array(z.unknown()) });

// One door-mounted server's tools, as the door answers the turn's loop: in the turn's dialect. A target the daemon does
// not answer itself (an extension's backend, a browser) lists nothing here; outsideServers counts those.
const doorTools = async (mounts: TurnMounts, tool: { readonly name: string; readonly token?: string | undefined }): Promise<readonly unknown[]> => {
    const reach = mounts.resolve(tool.token ?? "", tool.name);
    if ("refused" in reach || reach.target.kind !== "daemon") {
        return [];
    }
    const message = { jsonrpc: "2.0" as const, id: 1, method: "tools/list", params: {} };
    const answered = listedIn(reach.schemaDialect, message, await reach.target.server.handle(message));
    return ListedSchema.safeParse(answered?.result).data?.tools ?? [];
};

// One in-process server's tools (the Claude Code loop's), in the turn's dialect.
const sdkTools = (request: AgentRequest, config: Parameters<typeof sdkToolListing>[0]): readonly unknown[] => {
    const listing = sdkToolListing(config);
    if (listing === undefined) {
        return [];
    }
    const shown = request.tools.schemaDialect === undefined ? listing : builtListingIn(request.tools.schemaDialect, listing);
    return ListedSchema.safeParse(shown).data?.tools ?? [];
};

export interface OpeningShare {
    // The system text and notes the sandbox composed, and the turn's own words.
    readonly composed: number;
    // The definitions of the daemon's own tools the turn mounted.
    readonly tools: number;
}

/**
 * The sandbox's share of the request a turn's loop is handed: the instructions it composed (a Pi turn's skill note
 * among them), the notes and the words, and the definitions of the daemon tools it mounted, through the door or in
 * process. The Claude Code loop composes its guidance and builds its question, page, code and terminal servers once it
 * runs (claude-code-runner.ts); those are its own share here, and the guidance block is held by guidance-budget.test.ts.
 */
const daemonShare = async (request: AgentRequest, mounts: TurnMounts, skillNote?: string): Promise<OpeningShare> => {
    const { spec, tools } = request;
    const text = [spec.systemPrompt ?? "", spec.systemAppend ?? "", skillNote ?? "", composeWirePrompt(spec.notes ?? [], spec.prompt)];
    const listed = [
        ...(await Promise.all((tools.remote ?? []).map((tool) => doorTools(mounts, tool)))).flat(),
        ...Object.values(tools.sdkServers ?? {}).flatMap((config) => sdkTools(request, config)),
    ];
    return {
        composed: estimateTokens(text.filter((part) => part !== "").join("\n\n")),
        tools: listed.length === 0 ? 0 : estimateTokens(JSON.stringify(listed)),
    };
};

export interface OpeningSize {
    readonly system: number;
    readonly tools: number;
    readonly messages: number;
    readonly total: number;
}

const ItemSchema = z.object({ role: z.string().optional(), content: z.array(z.object({ text: z.string().optional() })).optional() });
const WireSchema = z.object({ instructions: z.string().optional(), input: z.array(z.unknown()), tools: z.array(z.unknown()).optional() });

/**
 * A recorded request (fake-model keeps every surface in Responses shape) split as a server's chat template sees it:
 * the system text (instructions, system and developer messages), the tool definitions, and the conversation's messages.
 */
export const requestSize = (request: ResponsesRequest): OpeningSize => {
    const wire = WireSchema.parse(request);
    const items = wire.input.flatMap((raw) => ItemSchema.safeParse(raw).data ?? []);
    const textOf = (kept: readonly z.infer<typeof ItemSchema>[]): string =>
        kept.flatMap((item) => (item.content ?? []).map((part) => part.text ?? "")).join("\n");
    const systemRoles = new Set(["system", "developer"]);
    const system = estimateTokens([wire.instructions ?? "", textOf(items.filter((item) => systemRoles.has(item.role ?? "")))].join("\n"));
    const tools = wire.tools === undefined ? 0 : estimateTokens(JSON.stringify(wire.tools));
    const messages = estimateTokens(textOf(items.filter((item) => !systemRoles.has(item.role ?? ""))));
    return { system, tools, messages, total: system + tools + messages };
};

/** The sandbox's share of what a turn's loop was handed, read while the turn's mounts are still leased. */
export interface OpeningCapture {
    share?: OpeningShare;
}

type Loops = Pick<Services, "agent" | "piAgent" | "grokAgent" | "codexAgent">;

// A loop that runs nothing: the turn ends as soon as it starts.
async function* idle(): AsyncGenerator<AgentEvent> {
    yield* [];
}

/**
 * The loops a turn's plan may hand its request to, each measuring the sandbox's share of what it was handed, then running
 * the loop given, if any. A Pi turn's skill index rides its options, not its request (pi-endpoint-plan.ts).
 */
export const recordingLoops = (mounts: TurnMounts, into: OpeningCapture, run: Partial<Loops> = {}): Loops => {
    async function* recorded(
        request: AgentRequest,
        skillNote: string | undefined,
        loop: () => AsyncGenerator<AgentEvent>,
    ): AsyncGenerator<AgentEvent> {
        into.share = await daemonShare(request, mounts, skillNote);
        yield* loop();
    }
    return {
        agent: (request) => recorded(request, undefined, () => run.agent?.(request) ?? idle()),
        piAgent: (config, request, options) =>
            recorded(request, options?.endpoint?.skillNote, () => run.piAgent?.(config, request, options) ?? idle()),
        grokAgent: (request) => recorded(request, undefined, () => run.grokAgent?.(request) ?? idle()),
        codexAgent: (request) => recorded(request, undefined, () => run.codexAgent?.(request) ?? idle()),
    };
};
