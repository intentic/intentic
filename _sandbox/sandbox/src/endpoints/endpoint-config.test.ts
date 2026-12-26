import { anthropicSignIn, claudeAnthropicTraits, unversionedBase, versionedBase } from "./endpoint-config.js";

/* Where a pasted base URL's version segment is, read the same way by every consumer. */

test("a base without a version gets /v1; one that names its version is taken as it is", () => {
    expect(versionedBase("http://host.docker.internal:11434")).toBe("http://host.docker.internal:11434/v1");
    expect(versionedBase("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
    expect(versionedBase("https://api.z.ai/api/coding/paas/v4")).toBe("https://api.z.ai/api/coding/paas/v4");
    // Google's OpenAI-compatible surface sits below a pre-release version: /v1 appended there is a 404.
    expect(versionedBase("https://generativelanguage.googleapis.com/v1beta/openai")).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    // A segment that only starts like a version is not one.
    expect(versionedBase("https://example.com/v1/openaix")).toBe("https://example.com/v1/openaix/v1");
    expect(unversionedBase("https://api.anthropic.com/v1")).toBe("https://api.anthropic.com");
});

// The wrong wire for a model is a 400 on every turn.
test.each([
    [["claude-opus-5-6", "claude-opus-4-7", "us.anthropic.claude-opus-5-6-v1:0", "claude-opus-5-6[1m]", "claude-mythos-preview"], { adaptive: true, noTemperature: true, extraEfforts: ["xhigh", "max"] }],
    [["claude-opus-4-6", "claude-opus-4-6@20260205"], { adaptive: true, noTemperature: false, extraEfforts: ["max"] }],
    [["claude-haiku-4-5-20251001", "claude-opus-4-20250514", "claude-3-7-sonnet-20250219"], { adaptive: false, noTemperature: false, extraEfforts: [] }],
    [["kimi-k3", "qwen3.5:9b"], undefined],
] as const)("%p take %p on the Messages API", (ids, traits) => {
    expect(ids.map(claudeAnthropicTraits)).toEqual(ids.map(() => traits as ReturnType<typeof claudeAnthropicTraits>));
});

test.each([
    ["a key", { apiKey: "k" }, { token: "k", headers: {} }],
    ["nothing", {}, { token: "", headers: {} }],
    ["a header and no key", { headers: "x-api-key: k" }, { token: "", headers: { "x-api-key": "k" } }],
    // The CLI sends its own token in place of a header by that name, so the owner's has to be that token.
    ["a bearer among the headers, over the key", { apiKey: "k", headers: "authorization: Bearer mine\nX-Team: core" }, { token: "mine", headers: { "X-Team": "core" } }],
    ["another scheme, left as it is", { headers: "Authorization: Basic abc" }, { token: "", headers: { Authorization: "Basic abc" } }],
])("an Anthropic endpoint is signed in to with %s", (_with, config, signIn) => {
    expect(anthropicSignIn(config)).toEqual(signIn);
});
