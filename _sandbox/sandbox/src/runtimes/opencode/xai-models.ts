// xAI's live model catalog: OpenCode's provider.list() serves a static models.dev snapshot that can be empty for xai or
// default to a retired id xAI rejects. Resolves straight from xAI instead; a subscription-OAuth token can't enumerate
// models via REST, so this falls back to probing chat and reading valid ids out of the "Did you mean" rejection.
// Queries use the OAuth access token OpenCode persisted.
import { authHeader, listModels, suggestedModels } from "../../agent/models/model-discovery.js";

// xAI's provider id in OpenCode and models.dev: the key OpenCode files the Grok login under, the one Grok account's id,
// and the backend an OpenCode turn that names none runs on. Gemini's is OPENCODE_GEMINI_PROVIDER.
export const OPENCODE_XAI_PROVIDER = "xai";

// Where xAI answers, and where OpenCode's xAI provider sends its requests unless told otherwise.
export const XAI_BASE = "https://api.x.ai/v1";
const XAI_MODELS_URL = `${XAI_BASE}/models`;
const XAI_LANGUAGE_MODELS_URL = `${XAI_BASE}/language-models`;
const XAI_CHAT_URL = `${XAI_BASE}/chat/completions`;
// Deliberately-invalid model id, used only to elicit xAI's "Did you mean" list; never runs inference.
const PROBE_MODEL = "intentic-model-probe";

// Never-empty floor for xaiModels(), served only when live discovery and the persisted catalog are both empty; a stale
// seed self-heals via the first turn's "Did you mean" rejection.
export const SEED_XAI_MODELS: readonly string[] = ["grok-4.7", "grok-4.6"];

// The reasoning tiers xAI takes per model, in the shared vocabulary (EFFORT_TIERS): only the Grok 3 Mini line accepts a
// reasoning effort, and every other model refuses the parameter outright (xAI's reasoning guide, matched by OpenCode's
// own catalog), so a model off this list offers no effort rather than a refusal.
const XAI_EFFORTS: readonly (readonly [pattern: RegExp, efforts: readonly string[]])[] = [[/^grok-3-mini\b/i, ["low", "high"]]];

export const xaiEffortsOf = (id: string): readonly string[] => XAI_EFFORTS.find(([pattern]) => pattern.test(id))?.[1] ?? [];

// Excludes xAI's media-generation models (image/video), which 400 on the chat endpoint; vision chat models (image
// input, text output) aren't matched, so they're kept.
export const isChatModel = (id: string): boolean => !/imagine|image|video/i.test(id);

// Valid model ids xAI names in its "Did you mean: a, b, c?" rejection; every xAI chat model is `grok-…`, so the pattern
// matches the family alone.
export const parseModelSuggestions = (message: string): string[] => suggestedModels(message, /grok[\w.-]+/gi);

// Resolves xAI's model catalog: tries the REST catalogs first (/models, then /language-models), then probes the chat
// endpoint with an invalid model and reads valid ids out of xAI's rejection. Returns [] only if xAI names none.
export const discoverXaiModels = async (accessToken: string, fetchImpl: typeof fetch = fetch): Promise<string[]> => {
    for (const url of [XAI_MODELS_URL, XAI_LANGUAGE_MODELS_URL]) {
        // a ladder: the second endpoint is asked only when the first says nothing
        const ids = (await listModels(url, accessToken, fetchImpl)).map((model) => model.id).filter(isChatModel);
        if (ids.length > 0) {
            return ids;
        }
    }
    const response = await fetchImpl(XAI_CHAT_URL, {
        method: "POST",
        headers: { ...authHeader(accessToken), "content-type": "application/json" },
        body: JSON.stringify({ model: PROBE_MODEL, messages: [{ role: "user", content: "." }], max_tokens: 1 }),
    }).catch(() => undefined); // allow(silent-catch): an unreachable probe names no model, the same as a refusal naming none
    if (response === undefined || response.ok) {
        return [];
    }
    // allow(silent-catch): a rejection whose body is not JSON names no model
    const body = (await response.json().catch(() => undefined)) as { error?: { message?: string } | string } | undefined;
    const message = typeof body?.error === "string" ? body.error : (body?.error?.message ?? "");
    return parseModelSuggestions(message).filter(isChatModel);
};
