import { errorMessage } from "@intentic/base/errors";
import { type JsonValue, parseJsonOr, parseJsonWith } from "@intentic/base/json";
import { oneLine } from "@intentic/base/one-line";
import { isLocalModelServer } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ResolvedReasoning, templateArgsToSend } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import {
    isAdminGrantedAllowanceText,
    isAuthFailureText,
    isKeyRefusalText,
    isOrgDisabledText,
    isPlanExpiredText,
    isRateLimited,
    isVerificationAskText,
} from "../engines/failure-sentences.js";
import { opt } from "../opt.js";
import { claudeAnthropicTraits, endpointHeaders, unversionedBase, versionedBase } from "./endpoint-config.js";

// Whether one endpoint model can call a tool, asked the only way that answers it: one chat request carrying one trivial
// tool and a question only that tool can answer. A local model can fail at three layers no listing reveals (a chat
// template with no tool syntax, a server parser that does not read the model's syntax back, a model that writes the
// call as prose), and llama.cpp's /props speaks for the first alone. OpenClaw sets a local model as default only after
// the same check (refs/openclaw/extensions/llama-cpp/src/setup.ts). tool_choice is left at auto, as a turn sends it: a
// forced choice makes llama.cpp and vLLM constrain the reply to the tool's grammar and pass a model that fails every turn.

// verified and failed are verdicts about the model; unreachable says nothing about it (the server was down, busy, out
// of time, or refused the key), so nothing is kept and a later read asks again.
export type SmokeOutcome =
    | { readonly kind: "verified" }
    | { readonly kind: "failed"; readonly reason: string }
    | { readonly kind: "unreachable"; readonly reason: string };

const SMOKE_TOOL = "get_weather";
const SMOKE_PROMPT = "What is the weather in Paris right now? Use the get_weather tool to find out.";
const SMOKE_DESCRIPTION = "Get the current weather for a city.";
const SMOKE_PARAMETERS = {
    type: "object",
    properties: { city: { type: "string", description: "The city's name, such as Paris." } },
    required: ["city"],
} as const;

// Room for a reasoning model to think before it calls; one that answers directly stops after a few dozen tokens.
const SMOKE_MAX_TOKENS = 1024;
// The Messages API's smallest thinking budget, for a profile that turns thinking on without naming one.
const ANTHROPIC_MIN_BUDGET = 1024;
// A local server may load the weights first, minutes on a CPU; a hosted API that has not answered in a minute is down.
export const LOCAL_SMOKE_TIMEOUT_MS = 5 * 60_000;
export const REMOTE_SMOKE_TIMEOUT_MS = 60_000;
// Long enough to show what the model wrote instead, short enough to sit on one row.
const SNIPPET_CHARS = 120;

// Statuses that are about the server's or account's moment, not the model: try again later rather than mark it. 401/402/403
// are the key or billing, which every turn would hit too and which a corrected or topped-up key fixes; 529 is Anthropic's
// overloaded status. Every other status (unless its body names an account/billing/usage-limit refusal, below) is the server's
// answer to a request with tools (vLLM's 400 without --enable-auto-tool-choice, Ollama's 400 "does not support tools",
// OpenRouter's 404 "No endpoints found that support tool use", llama.cpp's 500 on a template that cannot render them), which
// is the verdict.
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 408, 425, 429, 502, 503, 504, 529]);

// Account, key, billing, usage-limit and rate-limit refusals also arrive as HTTP 400 (Anthropic's "You have reached your
// specified API usage limits…" and "Your credit balance is too low…"): none of them say anything about whether the model can
// call tools, so they must not stamp the model failed (which demotes every chat on it to Lean/Pi) or burn through the rest of
// the catalog.
const isUnreachableError = (status: number, message: string): boolean =>
    TRANSIENT_STATUSES.has(status) ||
    isKeyRefusalText(message) ||
    isRateLimited(message) ||
    isAuthFailureText(message) ||
    isOrgDisabledText(message) ||
    isPlanExpiredText(message) ||
    isVerificationAskText(message) ||
    isAdminGrantedAllowanceText(message);

// What a model writes when its template or server leaves the call as text: Hermes/Qwen `<tool_call>`, Mistral
// `[TOOL_CALLS]`, Llama's `<|python_tag|>` and `<function=…>`, DeepSeek's `<｜tool▁call▁begin｜>`, Gemma's
// `<start_function_call>`, and the bare JSON or call syntax a model falls back on when it knows of no other.
const TEXT_TOOL_CALL: readonly RegExp[] = [
    /<\/?tool_call>/i,
    /\[TOOL_CALLS\]/,
    /<\|python_tag\|>/,
    /<function[=\s>]/i,
    /tool[_▁]calls?[_▁](?:begin|section)/i,
    /<start_function_call>/i,
    /"name"\s*:\s*"get_weather"/,
    /"(?:tool_calls|function_call)"\s*:/,
    /\bget_weather\s*\(/,
];

const snippet = (text: string): string => oneLine(text, SNIPPET_CHARS);

const NOT_JSON = Symbol("not JSON");

// A call's arguments as both protocols leave them: JSON text from every OpenAI-compatible server (an object from a few),
// an object on the Messages API. `value` is absent where the text did not parse.
interface CallArguments {
    readonly text: string;
    readonly value?: JsonValue;
}
const ArgumentsFromObjectSchema = z.record(z.string(), z.json()).transform((value): CallArguments => ({ text: JSON.stringify(value), value }));
const ArgumentsSchema = z.union([
    z.string().transform((text): CallArguments => {
        const value = parseJsonOr(text, NOT_JSON);
        return value === NOT_JSON ? { text } : { text, value };
    }),
    ArgumentsFromObjectSchema,
]);

interface SmokeCall {
    readonly name: string;
    readonly args: CallArguments;
}

// A reply read down to what the verdict needs, whichever protocol carried it.
interface SmokeReply {
    readonly calls: readonly SmokeCall[];
    readonly text: string;
    // The reply stopped at max_tokens.
    readonly truncated: boolean;
}

const OpenAiContentSchema = z
    .union([z.string(), z.array(z.object({ text: z.string().optional() }).loose()).transform((parts) => parts.map((part) => part.text ?? "").join(""))])
    .nullish()
    .transform((text) => text ?? "");

const OpenAiReplySchema = z
    .object({
        choices: z
            .array(
                z.object({
                    message: z.object({
                        content: OpenAiContentSchema,
                        tool_calls: z.array(z.object({ function: z.object({ name: z.string(), arguments: ArgumentsSchema }) }).loose()).nullish(),
                    }),
                    finish_reason: z.string().nullish(),
                }),
            )
            .min(1),
    })
    .transform((reply): SmokeReply => {
        const [choice] = reply.choices;
        return {
            calls: (choice?.message.tool_calls ?? []).map((call) => ({ name: call.function.name, args: call.function.arguments })),
            text: choice?.message.content ?? "",
            truncated: choice?.finish_reason === "length",
        };
    });

// Thinking, redacted thinking and anything newer add nothing to the verdict and are read as empty.
const AnthropicBlockSchema = z.union([
    z.object({ type: z.literal("tool_use"), name: z.string(), input: ArgumentsFromObjectSchema }).transform((block) => ({ call: { name: block.name, args: block.input }, text: "" })),
    z.object({ type: z.literal("text"), text: z.string() }).transform((block) => ({ call: undefined, text: block.text })),
    z.object({ type: z.string() }).transform(() => ({ call: undefined, text: "" })),
]);

const AnthropicReplySchema = z.object({ content: z.array(AnthropicBlockSchema), stop_reason: z.string().nullish() }).transform(
    (reply): SmokeReply => ({
        calls: reply.content.flatMap((block) => (block.call === undefined ? [] : [block.call])),
        text: reply.content.map((block) => block.text).join(""),
        truncated: reply.stop_reason === "max_tokens",
    }),
);

const CitySchema = z.object({ city: z.string().trim().min(1) });

const argumentsVerdict = (args: CallArguments): SmokeOutcome => {
    if (args.value === undefined) {
        return { kind: "failed", reason: `called ${SMOKE_TOOL} with arguments that are not JSON: ${snippet(args.text)}` };
    }
    return CitySchema.safeParse(args.value).success
        ? { kind: "verified" }
        : { kind: "failed", reason: `called ${SMOKE_TOOL} without the required city: ${snippet(args.text)}` };
};

const replyVerdict = (reply: SmokeReply): SmokeOutcome => {
    const call = reply.calls.find((candidate) => candidate.name === SMOKE_TOOL);
    if (call !== undefined) {
        return argumentsVerdict(call.args);
    }
    const [other] = reply.calls;
    if (other !== undefined) {
        return { kind: "failed", reason: `called ${snippet(other.name)} instead of ${SMOKE_TOOL}` };
    }
    if (TEXT_TOOL_CALL.some((pattern) => pattern.test(reply.text))) {
        return { kind: "failed", reason: `wrote the call as text instead of making it: ${snippet(reply.text)}` };
    }
    if (reply.truncated) {
        return { kind: "failed", reason: `used all ${SMOKE_MAX_TOKENS} tokens without calling the tool` };
    }
    return reply.text.trim() === ""
        ? { kind: "failed", reason: "answered with nothing and called no tool" }
        : { kind: "failed", reason: `answered in text without calling the tool: ${snippet(reply.text)}` };
};

// The effort a turn naming none would send: the profile's default, never one under omit (the schema holds a default to
// the profile's own list).
const effortOf = (profile: ResolvedReasoning | undefined): string | undefined => (profile?.mode === "omit" ? undefined : profile?.defaultEffort);

// No num_ctx, no options: Ollama reloads a model whose window differs from the one it holds, so a test that named one
// would load the model at a window the next turn then reloads it from.
const openAiRequest = (model: Model) => ({
    model: model.id,
    messages: [{ role: "user", content: SMOKE_PROMPT }],
    tools: [{ type: "function", function: { name: SMOKE_TOOL, description: SMOKE_DESCRIPTION, parameters: SMOKE_PARAMETERS } }],
    temperature: 0,
    max_tokens: SMOKE_MAX_TOKENS,
    stream: false,
    ...opt("reasoning_effort", effortOf(model.reasoning)),
    ...opt("chat_template_kwargs", templateArgsToSend(model.reasoning)),
});

// No temperature: newer Claude models refuse the field outright ("`temperature` is deprecated for this model"), which
// would fail the test on a model that calls tools fine. Adaptive Claude models (4.6+/5.x) also reject
// `thinking: { type: "enabled" }` and take `type: "adaptive"` with `output_config.effort`; older and non-Claude Messages
// models take `type: "enabled"` with a budget below `max_tokens`.
const anthropicRequest = (model: Model) => {
    const profile = model.reasoning;
    const base = {
        model: model.id,
        messages: [{ role: "user", content: SMOKE_PROMPT }],
        tools: [{ name: SMOKE_TOOL, description: SMOKE_DESCRIPTION, input_schema: SMOKE_PARAMETERS }],
    };
    if (profile?.thinking === true) {
        if (claudeAnthropicTraits(model.id)?.adaptive === true) {
            const effort = effortOf(profile);
            return {
                ...base,
                max_tokens: ANTHROPIC_MIN_BUDGET + SMOKE_MAX_TOKENS,
                thinking: { type: "adaptive" },
                ...opt("output_config", effort === undefined ? undefined : { effort }),
            };
        }
        const budget = profile.budgetTokens ?? ANTHROPIC_MIN_BUDGET;
        return { ...base, max_tokens: budget + SMOKE_MAX_TOKENS, thinking: { type: "enabled", budget_tokens: budget } };
    }
    const disabled = profile?.thinking === false ? { type: "disabled" } : undefined;
    return { ...base, max_tokens: SMOKE_MAX_TOKENS, ...opt("thinking", disabled) };
};

// The message a server put in its error body, in the shapes OpenAI, Anthropic, Ollama, vLLM and llama.cpp use.
const ErrorMessageSchema = z.union([
    z.object({ error: z.object({ message: z.string() }) }).transform((body) => body.error.message),
    z.object({ error: z.string() }).transform((body) => body.error),
    z.object({ message: z.string() }).transform((body) => body.message),
    z.object({ detail: z.string() }).transform((body) => body.detail),
]);

const durationWords = (ms: number): string => (ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);

export const smokeTimeoutMs = (config: EndpointConfig): number => (isLocalModelServer(config.baseUrl) ? LOCAL_SMOKE_TIMEOUT_MS : REMOTE_SMOKE_TIMEOUT_MS);

export interface SmokeOptions {
    readonly fetchImpl: typeof fetch;
    // Overrides the protocol's own timeout (smokeTimeoutMs); a test's knob.
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}

// One request, never retried here: the caller keeps the verdict and decides when to ask again.
export const smokeTestToolCalls = async (config: EndpointConfig, model: Model, options: SmokeOptions): Promise<SmokeOutcome> => {
    const anthropic = config.protocol === "anthropic";
    const url = anthropic ? `${unversionedBase(config.baseUrl)}/v1/messages` : `${versionedBase(config.baseUrl)}/chat/completions`;
    const timeoutMs = options.timeoutMs ?? smokeTimeoutMs(config);
    const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal === undefined ? [] : [options.signal])];
    let response: Response;
    let text: string;
    try {
        response = await options.fetchImpl(url, {
            method: "POST",
            headers: { ...endpointHeaders(config), "content-type": "application/json" },
            body: JSON.stringify(anthropic ? anthropicRequest(model) : openAiRequest(model)),
            signal: AbortSignal.any(signals),
        });
        text = await response.text();
    } catch (error) {
        const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        return {
            kind: "unreachable",
            reason: timedOut ? `no answer within ${durationWords(timeoutMs)}` : `could not reach the server: ${snippet(errorMessage(error))}`,
        };
    }
    if (!response.ok) {
        const message = parseJsonWith(text, ErrorMessageSchema) ?? text;
        const reason = `HTTP ${response.status}: ${snippet(message) || response.statusText}`;
        return isUnreachableError(response.status, message) ? { kind: "unreachable", reason } : { kind: "failed", reason };
    }
    const reply = parseJsonWith(text, anthropic ? AnthropicReplySchema : OpenAiReplySchema);
    return reply === undefined ? { kind: "failed", reason: `answered with something other than a chat reply: ${snippet(text)}` } : replyVerdict(reply);
};
