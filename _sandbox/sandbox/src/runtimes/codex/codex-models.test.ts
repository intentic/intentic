import { CODEX_ADVISORY, discoverCodexModels, discoverTranslatorCodexModels, isCodexModel, isCodexModelInvalid, isCodexSafetyFlag } from "./codex-models.js";

const serving = (data: readonly object[]): typeof fetch => (async () => Response.json({ data })) as unknown as typeof fetch;

test.each([
    ["gpt-5.6-sol", true], // a future release is kept without a code change
    ["gpt-5-codex", true],
    ["o3", true],
    ["codex-mini-latest", true],
    ["gpt-image-1", false],
    ["text-embedding-3-large", false],
    ["whisper-1", false],
    ["gpt-4o-realtime-preview", false],
    // The CLI's own auto-review model: a role, not a conversation partner.
    ["codex-auto-review", false],
])("%s is a model a conversation can run on: %s", async (id, kept) => {
    expect(isCodexModel(id)).toBe(kept);
    expect(await discoverCodexModels("tok", serving([{ id }]))).toEqual(kept ? [id] : []);
});

test("keeps only OpenAI-owned rows, because the translator's catalog carries every connected subscription", async () => {
    // One endpoint, several vendors. `gpt-oss-120b-medium` is Antigravity re-serving an open-weights model: an id no
    // pattern can tell from OpenAI's own, and one that answers a Codex turn with reasoning and no message at all.
    const rows = [
        { id: "gpt-5.6-sol", owned_by: "openai" },
        { id: "gpt-oss-120b-medium", owned_by: "antigravity" },
        { id: "codex-auto-review", owned_by: "openai" },
    ];
    expect(await discoverTranslatorCodexModels("http://127.0.0.1:8788", "local-bearer", serving(rows))).toEqual(["gpt-5.6-sol"]);
});

const ACCOUNT_REFUSAL = "The 'gpt-5-codex' model is not supported when using Codex with a ChatGPT account.";
// Codex emits this before running the turn perfectly well; one careless `not found` away from the self-heal path, which
// would unpin a model the subscription serves.
const METADATA_ADVISORY = "Model metadata for `gpt-5.6-sol` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.";

test.each([
    [ACCOUNT_REFUSAL, "invalid"],
    ["The model `gpt-5-foo` does not exist or you do not have access to it.", "invalid"],
    ["model not found", "invalid"],
    [METADATA_ADVISORY, "advisory"],
    // Issue #62: uncoded, the refusal climbed the stop ladder and was retried three times into the same flag.
    ["This content was flagged for possible cybersecurity risk. Try rephrasing your request.", "safety"],
    ["rate limit reached", undefined],
    // A tool's failure in the same words is not the model's: read as one, it unpinned a model that was serving.
    ["apply_patch failed: src/app.ts does not exist", undefined],
    ["The audit flagged 3 packages with a known risk", undefined],
])("reads %j as %s", (sentence, kind) => {
    expect({ invalid: isCodexModelInvalid(sentence), advisory: CODEX_ADVISORY.test(sentence), safety: isCodexSafetyFlag(sentence) }).toEqual({
        invalid: kind === "invalid",
        advisory: kind === "advisory",
        safety: kind === "safety",
    });
});
