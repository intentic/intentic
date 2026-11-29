import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { AgentCapabilities } from "../models/agent-runtimes.js";
import type { Model } from "./providers/provider-oauth.js";

// What a model endpoint declares about the reasoning its models accept: the effort values a chat template takes, or
// none at all, and what only a loop speaking straight to the endpoint can carry (a Thinking switch, a token budget,
// template arguments). A model behind a URL says nothing about any of this, so a stale pin's effort used to reach a
// template that rejected it, and the refusal read as the model being gone. Declared once for the endpoint, and
// overridden for one model by its exact id.

// Every reasoning tier an effort may name, weakest first: the one vocabulary every provider's ladder is read in
// (models/agent-catalog.ts EFFORT_TIERS is this list). Kept here, where nothing is imported but types, so a config
// schema can hold a list to it without reaching into the catalog.
export const EFFORT_TIER_VALUES = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export const EffortTierSchema = z.enum(EFFORT_TIER_VALUES);
export type EffortTier = z.infer<typeof EffortTierSchema>;

// inherit: an effort travels as it does on any route, held to `allowedEfforts` when the list names any.
// omit: no effort is ever sent, whatever the pin says; for a template that takes none (Qwen's `enable_thinking`).
export const ReasoningModeSchema = z.enum(["inherit", "omit"]);
export type ReasoningMode = z.infer<typeof ReasoningModeSchema>;

// Template arguments ride the request as `chat_template_kwargs`, which a server spreads into the template's render:
// bounded so a pasted document cannot become every request's payload, and never a name the request or the server's
// own render already uses, which a kwarg would shadow (`messages`) or smuggle past the effort check (`reasoning_effort`).
// `enable_thinking` is deliberately allowed: the profile's own `thinking` overrides it when both are said.
export const TEMPLATE_ARGS_MAX_DEPTH = 4;
export const TEMPLATE_ARGS_MAX_BYTES = 4096;
export const RESERVED_TEMPLATE_ARG_KEYS: readonly string[] = [
    // The request's own fields.
    "model",
    "messages",
    "tools",
    "tool_choice",
    "stream",
    "stream_options",
    "max_tokens",
    "max_completion_tokens",
    "reasoning_effort",
    "reasoning",
    "thinking",
    "response_format",
    "chat_template",
    "chat_template_kwargs",
    // What the server hands the template itself.
    "add_generation_prompt",
    "continue_final_message",
    "documents",
    "bos_token",
    "eos_token",
    "tokenize",
    "return_dict",
    "return_assistant_tokens_mask",
    "tools_in_user_message",
    "builtin_tools",
    "date_string",
];

export type TemplateArgs = z.infer<typeof TemplateArgsSchema>;

// How deep JSON text nests, read off the text itself: `{}` is 1, a scalar 0. Brackets inside strings do not count.
export const jsonDepth = (text: string): number => {
    let depth = 0;
    let deepest = 0;
    let inString = false;
    let escaped = false;
    for (const char of text) {
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === `"`) {
                inString = false;
            }
            continue;
        }
        if (char === `"`) {
            inString = true;
        } else if (char === "{" || char === "[") {
            depth += 1;
            deepest = Math.max(deepest, depth);
        } else if (char === "}" || char === "]") {
            depth -= 1;
        }
    }
    return deepest;
};

// Why a set of template arguments cannot be sent, or undefined when it can.
export const templateArgsIssue = (args: TemplateArgs): string | undefined => {
    const reserved = Object.keys(args).filter((key) => RESERVED_TEMPLATE_ARG_KEYS.includes(key));
    if (reserved.length > 0) {
        return `Template arguments cannot set ${reserved.join(", ")}: the request or the server already sets ${reserved.length === 1 ? "it" : "them"}.`;
    }
    const text = JSON.stringify(args);
    if (jsonDepth(text) > TEMPLATE_ARGS_MAX_DEPTH) {
        return `Template arguments nest at most ${TEMPLATE_ARGS_MAX_DEPTH} levels deep.`;
    }
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > TEMPLATE_ARGS_MAX_BYTES) {
        return `Template arguments are at most ${TEMPLATE_ARGS_MAX_BYTES} bytes as JSON; these are ${bytes}.`;
    }
    return undefined;
};

// zod drops a `__proto__` key from a record on its own; nothing else a JSON key can name reaches a prototype.
export const TemplateArgsSchema = z
    .record(z.string().min(1).max(64), z.json())
    .superRefine((args, ctx) => {
        const issue = templateArgsIssue(args);
        if (issue !== undefined) {
            ctx.addIssue({ code: "custom", message: issue });
        }
    })
    .describe("Arguments for the model's chat template, sent as chat_template_kwargs by a loop speaking straight to the endpoint.");

// The fields one profile holds, shared by the endpoint's own defaults, a model's override, and the profile resolved for
// one model (a catalog row's `reasoning`).
const profileFields = {
    mode: ReasoningModeSchema.optional().describe("inherit sends an effort as any route does, held to allowedEfforts where it names any; omit never sends one."),
    allowedEfforts: z
        .array(EffortTierSchema)
        .max(EFFORT_TIER_VALUES.length)
        .optional()
        .describe("The effort values the model's template accepts. Empty or absent leaves the effort to the loop's own standard values."),
    defaultEffort: EffortTierSchema.optional().describe("The effort sent when the pin names none."),
    thinking: z
        .boolean()
        .optional()
        .describe("Whether the model reasons before it answers, sent as the template's enable_thinking (or an Anthropic endpoint's thinking switch)."),
    budgetTokens: z.number().int().min(1024).max(1_000_000).optional().describe("A thinking budget in tokens, for an Anthropic-protocol endpoint."),
    templateArgs: TemplateArgsSchema.optional(),
};

// One profile as written: the endpoint's defaults, or one model's override under `models`.
export const ModelReasoningSchema = z.strictObject(profileFields);
export type ReasoningProfile = z.infer<typeof ModelReasoningSchema>;

// What makes one profile contradict itself, checked on the endpoint's defaults and on each model's resolved profile (an
// override can name a default its endpoint's list leaves out).
const profileIssues = (profile: ReasoningProfile): string[] => {
    const allowed = profile.allowedEfforts ?? [];
    const issues: string[] = [];
    if (new Set(allowed).size !== allowed.length) {
        issues.push("allowedEfforts names a value twice.");
    }
    if (profile.mode === "omit" && (allowed.length > 0 || profile.defaultEffort !== undefined)) {
        issues.push("omit sends no effort, so it takes no allowedEfforts or defaultEffort.");
    }
    if (profile.defaultEffort !== undefined && allowed.length > 0 && !allowed.includes(profile.defaultEffort)) {
        issues.push(`defaultEffort ${profile.defaultEffort} is not one of allowedEfforts (${allowed.join(", ")}).`);
    }
    return issues;
};

// A model's overrides replace its endpoint's field by field; template arguments merge key by key, the model's winning,
// so a model adds one argument without restating the endpoint's. A model that omits effort drops the endpoint's list and
// default, which only an inherit profile may hold.
export const mergeProfiles = (base: ReasoningProfile, own: ReasoningProfile | undefined): ReasoningProfile => {
    if (own === undefined) {
        return base;
    }
    const merged: ReasoningProfile = {};
    const mode = own.mode ?? base.mode;
    if (mode !== undefined) {
        merged.mode = mode;
    }
    const allowedEfforts = own.mode === "omit" ? undefined : (own.allowedEfforts ?? base.allowedEfforts);
    if (allowedEfforts !== undefined) {
        merged.allowedEfforts = allowedEfforts;
    }
    const defaultEffort = own.mode === "omit" ? undefined : (own.defaultEffort ?? base.defaultEffort);
    if (defaultEffort !== undefined) {
        merged.defaultEffort = defaultEffort;
    }
    const thinking = own.thinking ?? base.thinking;
    if (thinking !== undefined) {
        merged.thinking = thinking;
    }
    const budgetTokens = own.budgetTokens ?? base.budgetTokens;
    if (budgetTokens !== undefined) {
        merged.budgetTokens = budgetTokens;
    }
    if (base.templateArgs !== undefined || own.templateArgs !== undefined) {
        merged.templateArgs = { ...base.templateArgs, ...own.templateArgs };
    }
    return merged;
};

export const REASONING_MODELS_MAX = 200;

export const EndpointReasoningSchema = z
    .strictObject({
        ...profileFields,
        models: z
            .record(z.string().min(1).max(256), ModelReasoningSchema)
            .optional()
            .describe("Overrides for single models, keyed by the exact model id the endpoint serves; every other model keeps the endpoint's own profile."),
    })
    .superRefine((reasoning, ctx) => {
        const { models, ...defaults } = reasoning;
        for (const message of profileIssues(defaults)) {
            ctx.addIssue({ code: "custom", message });
        }
        const entries = Object.entries(models ?? {});
        if (entries.length > REASONING_MODELS_MAX) {
            ctx.addIssue({ code: "custom", message: `At most ${REASONING_MODELS_MAX} models may carry their own profile.`, path: ["models"] });
        }
        for (const [model, own] of entries) {
            const merged = mergeProfiles(defaults, own);
            const issue = merged.templateArgs === undefined ? undefined : templateArgsIssue(merged.templateArgs);
            for (const message of [...profileIssues(merged), ...(issue === undefined ? [] : [issue])]) {
                ctx.addIssue({ code: "custom", message: `${model}: ${message}`, path: ["models", model] });
            }
        }
    })
    .describe("What this endpoint's models accept for reasoning, with overrides by exact model id.");
export type EndpointReasoning = z.infer<typeof EndpointReasoningSchema>;

// The Reasoning field as the owner typed it: JSON text, kept as text like the endpoint's `headers` block so the form
// shows back exactly what was written, and parsed where it is read (parseEndpointReasoning). Validated on the way in,
// so a stored one always parses; blank is no profile.
export const REASONING_TEXT_MAX = 16_384;

// Why a Reasoning field's text cannot be stored, or undefined when it can.
export const reasoningTextIssues = (text: string): readonly string[] => {
    if (text.trim() === "") {
        return [];
    }
    const sentinel = Symbol("unparsed");
    const value = parseJsonOr(text, sentinel);
    if (value === sentinel) {
        return ["Reasoning must be a JSON object, such as {\"allowedEfforts\": [\"low\", \"medium\", \"high\"]}."];
    }
    const parsed = EndpointReasoningSchema.safeParse(value);
    return parsed.success
        ? []
        : parsed.error.issues.map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`));
};

export const ReasoningTextSchema = z
    .string()
    .max(REASONING_TEXT_MAX)
    .superRefine((text, ctx) => {
        for (const message of reasoningTextIssues(text)) {
            ctx.addIssue({ code: "custom", message: `Reasoning: ${message}` });
        }
    })
    .describe(
        'What the endpoint\'s models accept for reasoning, as JSON: {"mode": "inherit" | "omit", "allowedEfforts": [...], "defaultEffort", "thinking", "budgetTokens", "templateArgs": {...}, "models": {"<exact model id>": {...}}}.',
    );

// The stored text's profile; undefined for none, and for text an older or newer daemon stored that this one cannot read,
// which then runs as unprofiled rather than refusing every turn on the endpoint.
export const parseEndpointReasoning = (text: string | undefined): EndpointReasoning | undefined => {
    if (text === undefined || text.trim() === "") {
        return undefined;
    }
    const parsed = EndpointReasoningSchema.safeParse(parseJsonOr(text, undefined));
    return parsed.success ? parsed.data : undefined;
};

// The profile one model runs under once its endpoint's defaults and its own override are merged: what a catalog row
// carries, so every reader (the picker, the turn's plan, OpenCode's provider config) reads one resolved answer. `mode`
// is always said here. Not strict, so an older reader takes a row a newer daemon stamped.
export const ResolvedReasoningSchema = z
    .object({ ...profileFields, mode: ReasoningModeSchema })
    .describe("The reasoning profile its endpoint declares for this model. Absent where the endpoint declares none.");
export type ResolvedReasoning = z.infer<typeof ResolvedReasoningSchema>;

// How an endpoint's Reasoning field decides what one turn sends: the profile a model
// resolves to, the effort values a runtime can carry, and the one verdict on a pin's effort that the daemon's plan and
// the editor's picker both read, so the picker never offers what the daemon would refuse.

type Runtime = AgentCapabilities["runtime"];

// What the Claude Code loop can put on the wire: the Agent SDK's own EffortLevel. A tier outside it (`minimal`,
// `ultra`) has no spelling there, so a profile naming one is offered it only on a loop that can say it.
export const CLAUDE_CODE_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

// The standard effort values a runtime sends; undefined for an ACP agent, which settles an effort against its own
// `thought_level` options (acp-session-setup.ts) and so is the one judge of what it takes.
export const runtimeEfforts = (runtime: Runtime): readonly string[] | undefined => {
    if (runtime === "acp") {
        return undefined;
    }
    return runtime === "claude-code" ? CLAUDE_CODE_EFFORTS : EFFORT_TIER_VALUES;
};

// The profile one model of an endpoint runs under: the endpoint's defaults with that model's own entry, matched by its
// exact id, over them. Undefined where nothing the endpoint declares reaches it, so a profile written for one model
// leaves every other model on the endpoint as it was.
export const reasoningFor = (reasoning: EndpointReasoning | undefined, modelId: string | undefined): ResolvedReasoning | undefined => {
    if (reasoning === undefined) {
        return undefined;
    }
    const { models, ...defaults } = reasoning;
    // Own keys only: a model named `constructor` must not find Object's.
    const own = modelId !== undefined && models !== undefined && Object.hasOwn(models, modelId) ? models[modelId] : undefined;
    const merged = mergeProfiles(defaults, own);
    if (Object.keys(merged).length === 0) {
        return undefined;
    }
    return { ...merged, mode: merged.mode ?? "inherit" };
};

// A catalog's rows with each model's resolved profile on it, read from the endpoint's stored Reasoning text. Stamped as
// the catalog is served, never into the probed catalog itself, so an edit to the field reaches the next read.
export const withReasoning = (rows: readonly Model[], reasoningText: string | undefined): Model[] => {
    const reasoning = parseEndpointReasoning(reasoningText);
    return rows.map((row) => {
        const { reasoning: _stale, ...bare } = row;
        const resolved = reasoningFor(reasoning, row.id);
        return resolved === undefined ? bare : { ...bare, reasoning: resolved };
    });
};

// The effort values a profile offers on a runtime: none under omit, the declared list less what the runtime cannot
// send, or undefined where the profile leaves the ladder to the route's own (inherit with no list), which is where a
// vendor key's inherited ladder and every unprofiled route keep their existing behaviour.
export const profileEfforts = (profile: ResolvedReasoning | undefined, runtime: Runtime): readonly string[] | undefined => {
    if (profile === undefined) {
        return undefined;
    }
    if (profile.mode === "omit") {
        return [];
    }
    const allowed = profile.allowedEfforts ?? [];
    if (allowed.length === 0) {
        return undefined;
    }
    const sendable = runtimeEfforts(runtime);
    return sendable === undefined ? allowed : allowed.filter((effort) => sendable.includes(effort));
};

// What a turn does with the effort its pin names. `send` carries the effort to put on the wire (undefined for none) and,
// where one was taken off, what it was; `invalid` is an explicit effort a profiled model does not take, which the turn
// is refused over with the choices it does.
export type EffortDecision =
    | { readonly kind: "send"; readonly effort: string | undefined; readonly dropped?: string }
    | { readonly kind: "invalid"; readonly effort: string; readonly allowed: readonly string[] };

// The one verdict on an effort, given the model's resolved profile (undefined off an endpoint, or for a model it does not
// profile) and the runtime that sends it:
// - omit: nothing is sent, whatever was asked.
// - a declared list: an explicit effort must be on it (less what the runtime cannot send); none asked sends the
//   profile's default.
// - no list: the runtime's standard values go as they always did, and anything else (`27b`, a model name a broken pin
//   carried) is dropped rather than handed to a template that rejects it.
export const decideEffort = (requested: string | undefined, profile: ResolvedReasoning | undefined, runtime: Runtime): EffortDecision => {
    if (profile?.mode === "omit") {
        return requested === undefined ? { kind: "send", effort: undefined } : { kind: "send", effort: undefined, dropped: requested };
    }
    const offered = profileEfforts(profile, runtime);
    if (offered !== undefined) {
        if (requested === undefined) {
            const fallback = profile?.defaultEffort;
            return { kind: "send", effort: fallback !== undefined && offered.includes(fallback) ? fallback : undefined };
        }
        return offered.includes(requested) ? { kind: "send", effort: requested } : { kind: "invalid", effort: requested, allowed: offered };
    }
    const wanted = requested ?? profile?.defaultEffort;
    const sendable = runtimeEfforts(runtime);
    if (wanted === undefined || sendable === undefined || sendable.includes(wanted)) {
        return { kind: "send", effort: wanted };
    }
    return { kind: "send", effort: undefined, dropped: wanted };
};

// The template arguments a loop speaking straight to the endpoint sends: the profile's own, with an explicit Thinking
// choice written over any `enable_thinking` they carry. Undefined when there is nothing to send.
export const templateArgsToSend = (profile: ResolvedReasoning | undefined): TemplateArgs | undefined => {
    if (profile === undefined) {
        return undefined;
    }
    if (profile.thinking === undefined) {
        return profile.templateArgs;
    }
    return { ...profile.templateArgs, enable_thinking: profile.thinking };
};

// The parts of a profile only a loop speaking straight to the endpoint carries (OpenCode on it): the Claude Code loop
// reaches an OpenAI-protocol endpoint through the translator, whose request has no place for any of them. Empty where
// the profile declares none, which is when no hint is owed.
export const DIRECT_ONLY_SETTINGS = ["thinking", "budgetTokens", "templateArgs"] as const;
export type DirectOnlySetting = (typeof DIRECT_ONLY_SETTINGS)[number];
export const directOnlySettings = (profile: ResolvedReasoning | undefined): readonly DirectOnlySetting[] =>
    profile === undefined ? [] : DIRECT_ONLY_SETTINGS.filter((setting) => profile[setting] !== undefined);
