// harness-profile: how much harness a turn gets, decided by what its model can carry
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { TurnBriefingNoteId } from "../../schemas/roles.js";

/* ONE PROFILE PER TURN (2026-12-05).

   A frontier model on its vendor's own wire carries the whole harness: Claude Code's preset, this product's guidance,
   every mounted tool, subagents, pages. A model on somebody's llama.cpp cannot: all nine local-model turns in one
   sandbox's ledger failed or were cancelled, at 45k tokens of opening prompt against a 16k window, on a schema the
   server's grammar refused, or silent for minutes. What a turn is given was until now a scatter of experiments and
   window checks; a profile sets them together, resolved once from facts about the model (resolveHarnessProfile) and
   overridable where the owner knows better: on the endpoint card (per endpoint and per model), on the local model's
   card, and on a role card.

   The table below is data, read by the daemon (which applies it), the editor (which names the profile and offers the
   overrides) and each loop's adapter. A row says what the profile asks for; a loop that cannot do one of them keeps its
   own behaviour for it. */

export const HarnessProfileSchema = z
    .enum(["strong", "standard", "lean"])
    .describe(
        "How much harness a turn gets: `strong` the whole of it (a frontier model on its vendor's own wire), `standard` a shorter prompt and no tool search (a hosted open-weight model, an endpoint nothing is known about), `lean` a short imperative prompt, the core tools alone and no orchestration (a local server, a small window, a model that failed a tool call).",
    );
export type HarnessProfile = z.infer<typeof HarnessProfileSchema>;

export const HARNESS_PROFILES: readonly HarnessProfile[] = HarnessProfileSchema.options;

/** What a profile gives a turn: the design table's rows, one field each. */
export interface HarnessProfileSettings {
    /** What the editor calls it. */
    readonly label: "Full" | "Standard" | "Lean";
    /** The loops that serve it, preferred first; a provider offering none of them keeps its own default. */
    readonly loops: readonly ("claude-code" | "opencode" | "pi")[];
    /**
     * The base instructions: `preset` the loop's own preset under this product's guidance, as the owner's setting has
     * it; `short` the Intentic base, whichever built-in the setting names; `lean` the short imperative prompt in place
     * of both. An owner's custom prompt stands under every profile.
     */
    readonly basePrompt: "preset" | "short" | "lean";
    /** This product's guidance block: by the on-demand experiment's arm, always on demand, or not at all. */
    readonly guidance: "experiment" | "on-demand" | "none";
    /** The notes put before a message: all of them, the essential ones (role, file locations, landing checks), or the minimal ones (role, file locations). */
    readonly notes: "all" | "essential" | "minimal";
    /** The same as the briefing ids a role card can drop, which is how the notes are filtered (a card's own list joins it). */
    readonly briefingOmit: readonly TurnBriefingNoteId[];
    /** Whether connected tools' schemas wait behind the loop's tool search: by the experiment's arm, or never. */
    readonly toolSearch: "experiment" | "off";
    /**
     * Which of the daemon's own tools a turn is offered: `hot-set` every one, the hot ones loaded up front and the rest
     * behind the tool search where the turn has one; `core` the hot ones alone (read, write, edit, the shell and the
     * question card), everything else being a shell CLI.
     */
    readonly tools: "hot-set" | "core";
    /** Whether the guidance that moves between turns rides the message, so the system block stays byte-stable: by the experiment's arm, or always. */
    readonly stablePrompt: "experiment" | "on";
    /** The skill index: every description, descriptions cut to `descriptionChars`, or names alone; within `windowShare` of the window where a share is set. */
    readonly skillIndex: {
        readonly descriptions: "full" | "capped" | "names";
        readonly descriptionChars?: number;
        readonly windowShare?: number;
    };
    /** Subagents, workflows, plan mode, pages drawn in the chat, and a watch that wakes the conversation later. */
    readonly orchestration: boolean;
    /**
     * The signed-in accounts' browsers, the owner's computers and phones, their own browser and connected MCP servers:
     * `guardrails` as access and the owner's guardrails decide; `role` only the ones the worn role card names.
     */
    readonly reach: "guardrails" | "role";
    /** Tool schemas as their servers publish them, or reduced to what a grammar-constrained server compiles. */
    readonly schemaDialect: "as-is" | "grammar-safe";
    /** Who mends malformed model output: the loop alone, a light pass, or the full chain of repairs and guards. */
    readonly outputRepair: "loop" | "light" | "full";
    /** The context window: taken as known, probed from the server, or probed and enforced (`minimumWindow`). */
    readonly window: "known" | "probed" | "enforced";
    /** Under this many declared tokens a turn is refused with the fix, where the window is enforced. */
    readonly minimumWindow?: number;
    /** The share of the window at which the session is compacted; absent leaves the loop's own trigger. */
    readonly compactAt?: number;
    /** The share of the window one tool result may take; absent leaves the loop's own caps. */
    readonly toolResultShare?: number;
    /** Timeouts sized for a cloud API, or for a local server that may take minutes to its first token. */
    readonly timeouts: "cloud" | "local";
    /** How long the first token may take under `local` timeouts. */
    readonly firstTokenTimeoutMs?: number;
    /** Whether helper and side calls may run on the turn's own server while it runs; off for a single-slot server, where they evict its prompt cache. */
    readonly sideCalls: boolean;
    /** The opening prompt's budget in tokens, held by a test; absent is unbudgeted. */
    readonly promptBudgetTokens?: number;
}

// Every note a card may drop but the two a standard turn keeps: the landing checks, and the skill index its own row caps.
const ESSENTIAL_OMIT: readonly TurnBriefingNoteId[] = ["map", "context", "delegation", "dependencies", "repoSync", "handoff"];

/** Under this declared window a turn is lean, whatever serves it. */
export const LEAN_WINDOW_BELOW = 64_000;

/** The smallest declared window a lean turn is sent to; 32k as a server rounds it (32,000 and 32,768 both pass). */
export const LEAN_MINIMUM_WINDOW = 32_000;

/** The table's shape: a row for every profile (a `Record<HarnessProfile, HarnessProfileSettings>`, read-only). */
export type HarnessProfileTable = { readonly [Profile in HarnessProfile]: HarnessProfileSettings };

export const HARNESS_PROFILE_SETTINGS: HarnessProfileTable = {
    strong: {
        label: "Full",
        loops: ["claude-code"],
        basePrompt: "preset",
        guidance: "experiment",
        notes: "all",
        briefingOmit: [],
        toolSearch: "experiment",
        tools: "hot-set",
        stablePrompt: "experiment",
        skillIndex: { descriptions: "full" },
        orchestration: true,
        reach: "guardrails",
        schemaDialect: "as-is",
        outputRepair: "loop",
        window: "known",
        timeouts: "cloud",
        sideCalls: true,
    },
    standard: {
        label: "Standard",
        loops: ["claude-code", "opencode"],
        basePrompt: "short",
        guidance: "on-demand",
        notes: "essential",
        briefingOmit: ESSENTIAL_OMIT,
        toolSearch: "off",
        tools: "hot-set",
        stablePrompt: "on",
        skillIndex: { descriptions: "capped", descriptionChars: 200, windowShare: 0.05 },
        orchestration: true,
        reach: "guardrails",
        schemaDialect: "grammar-safe",
        outputRepair: "light",
        window: "probed",
        compactAt: 0.85,
        toolResultShare: 0.3,
        timeouts: "cloud",
        sideCalls: true,
        promptBudgetTokens: 20_000,
    },
    lean: {
        label: "Lean",
        loops: ["pi", "claude-code"],
        basePrompt: "lean",
        guidance: "none",
        notes: "minimal",
        briefingOmit: [...ESSENTIAL_OMIT, "checks"],
        toolSearch: "off",
        tools: "core",
        stablePrompt: "on",
        skillIndex: { descriptions: "names", windowShare: 0.02 },
        orchestration: false,
        reach: "role",
        schemaDialect: "grammar-safe",
        outputRepair: "full",
        window: "enforced",
        minimumWindow: LEAN_MINIMUM_WINDOW,
        compactAt: 0.75,
        toolResultShare: 0.15,
        timeouts: "local",
        firstTokenTimeoutMs: 15 * 60_000,
        sideCalls: false,
        promptBudgetTokens: 8_000,
    },
};

// The override an endpoint card holds: for the endpoint as a whole, and for one of its models by the id its catalog
// names. This is the shape its `harness` field reads as; the field itself is that shape's JSON text (below).
export const EndpointHarnessSchema = z.object({
    profile: HarnessProfileSchema.optional().describe("The harness profile every model of this endpoint runs on, over what the sandbox would work out. Absent leaves it to the sandbox."),
    models: z
        .record(z.string().min(1).max(300), HarnessProfileSchema)
        .optional()
        .describe("The harness profile of single models, by the id the endpoint's catalog names them with; one named here wins over the endpoint's own."),
});
export type EndpointHarness = z.infer<typeof EndpointHarnessSchema>;

export const ENDPOINT_HARNESS_TEXT_MAX = 16_384;

/** Why a `harness` field's text cannot be stored, or nothing when it can. */
export const endpointHarnessTextIssues = (text: string): readonly string[] => {
    if (text.trim() === "") {
        return [];
    }
    const unparsed = Symbol("unparsed");
    const value = parseJsonOr(text, unparsed);
    if (value === unparsed) {
        return ['Harness must be a JSON object, such as {"profile": "lean"}.'];
    }
    const parsed = EndpointHarnessSchema.safeParse(value);
    return parsed.success ? [] : parsed.error.issues.map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`));
};

/**
 * An endpoint card's `harness` field: the override as JSON text. Text for the reason `headers` and `reasoning` are: a
 * card's config is flat scalars wherever it travels (the wire's CapabilitySummary, the catalog's join, the form), and a
 * nested value would fail the whole connection list's parse in an editor.
 */
export const EndpointHarnessTextSchema = z
    .string()
    .max(ENDPOINT_HARNESS_TEXT_MAX)
    .superRefine((text, ctx) => {
        for (const message of endpointHarnessTextIssues(text)) {
            ctx.addIssue({ code: "custom", message: `Harness: ${message}` });
        }
    })
    .describe(
        'Which harness profile the endpoint\'s turns run on, over what the sandbox works out, as JSON: {"profile": "strong" | "standard" | "lean", "models": {"<exact model id>": "strong" | "standard" | "lean"}}.',
    );

/**
 * The stored text's override; undefined for none, and for text an older or newer daemon stored that this one cannot
 * read, which then overrides nothing rather than refusing every turn on the endpoint.
 */
export const parseEndpointHarness = (text: string | undefined): EndpointHarness | undefined => {
    if (text === undefined || text.trim() === "") {
        return undefined;
    }
    const parsed = EndpointHarnessSchema.safeParse(parseJsonOr(text, undefined));
    return parsed.success ? parsed.data : undefined;
};

/** The text an override is stored as; undefined where it names nothing, so the field is cleared rather than kept as `{}`. */
export const endpointHarnessText = (harness: EndpointHarness): string | undefined => {
    const models = Object.entries(harness.models ?? {});
    if (harness.profile === undefined && models.length === 0) {
        return undefined;
    }
    // `profile` first and an empty `models` left out: JSON.stringify drops a key whose value is undefined.
    return JSON.stringify({ profile: harness.profile, models: models.length === 0 ? undefined : Object.fromEntries(models) });
};

/** The override an endpoint card holds for one model: the model's own, else the endpoint's, else none. */
export const endpointHarnessOverride = (harness: EndpointHarness | undefined, model: string | undefined): HarnessProfile | undefined =>
    (model === undefined ? undefined : harness?.models?.[model]) ?? harness?.profile;

// 10/8, 172.16/12, 192.168/16 (RFC 1918), 100.64/10 (CGNAT, where a tailnet's addresses live), 169.254/16 (link-local),
// 127/8 and 0.0.0.0 (this machine).
const localIpv4 = (host: string): boolean => {
    const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
    if (parts === undefined || parts.some((part) => part > 255)) {
        return false;
    }
    const [a = 0, b = 0] = parts;
    return (
        a === 10 ||
        a === 127 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        parts.every((part) => part === 0)
    );
};

// Loopback (::1), link-local (fe80::/10), unique local (fc00::/7, IPv6's private range), and an IPv4 address written
// as IPv6, which a parsed URL spells in hex (::ffff:c0a8:105 for 192.168.1.5).
const localIpv6 = (host: string): boolean => {
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mapped !== null) {
        const [high, low] = [Number.parseInt(mapped[1] ?? "0", 16), Number.parseInt(mapped[2] ?? "0", 16)];
        return localIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
    }
    return host === "::1" || host === "::" || /^fe[89ab][0-9a-f]:/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host);
};

// Names that only resolve on the machine or the network the sandbox sits in: Docker's own name for its host, and the
// suffixes reserved for a local network (RFC 6761, 6762, 8375 and ICANN's `.internal`).
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"] as const;

/**
 * Whether a model API's base URL points at a server on this machine or its own network (Ollama, LM Studio, llama.cpp,
 * a vLLM box down the hall) rather than a hosted one: `host.docker.internal`, localhost and loopback, a private address
 * (RFC 1918, 100.64.0.0/10, link-local, IPv6's unique local range) or a bare hostname. A URL that does not parse is not one.
 */
export const isLocalModelServer = (baseUrl: string): boolean => {
    let hostname: string;
    try {
        hostname = new URL(baseUrl).hostname;
    } catch {
        // allow(silent-catch): text that is no URL names no server; the endpoint's own probe is what reports it.
        return false;
    }
    const host = hostname.toLowerCase().replace(/\.$/, "");
    if (host === "") {
        return false;
    }
    if (host.startsWith("[")) {
        return localIpv6(host.slice(1, -1));
    }
    if (/^[\d.]+$/.test(host)) {
        return localIpv4(host);
    }
    return host === "localhost" || !host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
};

/** Whether a model row's tool-call smoke test came back; absent where nothing has run one. */
export const ToolCallsVerdictSchema = z.enum(["verified", "failed"]);
export type ToolCallsVerdict = z.infer<typeof ToolCallsVerdictSchema>;

/** What a turn's profile is resolved from. Every field absent is a first-party turn: strong. */
export interface HarnessProfileFacts {
    /** The `endpoint/<id>` provider's server; absent for every other provider. `managed` is the sandbox's own llama-server (a `localmodel` card). */
    readonly endpoint?: { readonly baseUrl: string; readonly managed?: boolean } | undefined;
    /** A hosted provider whose models are open-weight (provider-traits.ts `openWeight`). */
    readonly openWeight?: boolean | undefined;
    /** The window the model's server declares, in tokens; absent where it is unknown. */
    readonly window?: number | undefined;
    /** The model row's tool-call smoke test (schemas/providers/provider-oauth.ts `toolCalls`). */
    readonly toolCalls?: ToolCallsVerdict | undefined;
    /** The owner's overrides, each absent where none is set. The role card's wins, then the model's, then the endpoint's or the local model card's. */
    readonly overrides?: {
        readonly role?: HarnessProfile | undefined;
        readonly model?: HarnessProfile | undefined;
        readonly endpoint?: HarnessProfile | undefined;
    };
}

/** Why a turn got its profile, for the log and for a card that explains it. */
export type HarnessProfileReason = "override" | "local-model" | "local-server" | "small-window" | "tool-calls-failed" | "endpoint" | "open-weight" | "first-party";

export interface ResolvedHarnessProfile {
    readonly profile: HarnessProfile;
    readonly reason: HarnessProfileReason;
}

/** The profile a turn runs on, with the rule that decided it. Pure. */
export const explainHarnessProfile = (facts: HarnessProfileFacts): ResolvedHarnessProfile => {
    const override = facts.overrides?.role ?? facts.overrides?.model ?? facts.overrides?.endpoint;
    if (override !== undefined) {
        return { profile: override, reason: "override" };
    }
    if (facts.endpoint?.managed === true) {
        return { profile: "lean", reason: "local-model" };
    }
    if (facts.endpoint !== undefined && isLocalModelServer(facts.endpoint.baseUrl)) {
        return { profile: "lean", reason: "local-server" };
    }
    if (facts.window !== undefined && facts.window < LEAN_WINDOW_BELOW) {
        return { profile: "lean", reason: "small-window" };
    }
    if (facts.toolCalls === "failed") {
        return { profile: "lean", reason: "tool-calls-failed" };
    }
    if (facts.endpoint !== undefined) {
        return { profile: "standard", reason: "endpoint" };
    }
    return facts.openWeight === true ? { profile: "standard", reason: "open-weight" } : { profile: "strong", reason: "first-party" };
};

/** The profile a turn runs on: an override where one is set, else lean for a local or small or failing model, standard for any other endpoint or hosted open-weight model, strong otherwise. Pure. */
export const resolveHarnessProfile = (facts: HarnessProfileFacts): HarnessProfile => explainHarnessProfile(facts).profile;
