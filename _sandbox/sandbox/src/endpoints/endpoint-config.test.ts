import { claudeAnthropicTraits, unversionedBase, versionedBase } from "./endpoint-config.js";

/* Where a pasted base URL's version segment is, read the same way by every consumer. */

test("a base without a version gets /v1; one that names its version is taken as it is", () => {
    expect(versionedBase("http://host.docker.internal:11434")).toBe("http://host.docker.internal:11434/v1");
    expect(versionedBase("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
    expect(versionedBase("https://api.z.ai/api/coding/paas/v4")).toBe("https://api.z.ai/api/coding/paas/v4");
    // Google's OpenAI-compatible surface sits below a pre-release version: /v1 appended there is a 404.
    expect(versionedBase("https://generativelanguage.googleapis.com/v1beta/openai")).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    expect(versionedBase("https://example.com/v1beta")).toBe("https://example.com/v1beta");
    // A segment that only starts like a version is not one.
    expect(versionedBase("https://example.com/v1/openaix")).toBe("https://example.com/v1/openaix/v1");
});

test("the Anthropic root drops only a trailing /vN", () => {
    expect(unversionedBase("https://api.anthropic.com/v1")).toBe("https://api.anthropic.com");
    expect(unversionedBase("https://api.anthropic.com")).toBe("https://api.anthropic.com");
});

test("Claude models on Messages are sorted into legacy budget thinking, 4.6 adaptive, and 4.7+/5.x modern adaptive", () => {
    const modern = { adaptive: true, noTemperature: true, extraEfforts: ["xhigh", "max"] } as const;
    const adaptive46 = { adaptive: true, noTemperature: false, extraEfforts: ["max"] } as const;
    const legacy = { adaptive: false, noTemperature: false, extraEfforts: [] } as const;
    for (const id of [
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-opus-5-5",
        "claude-haiku-5-5",
        "claude-fable-5-2",
        "claude-opus-5",
        "claude-opus-4-8",
        "claude-opus-4-7",
        "anthropic/claude-opus-5-6",
        "us.anthropic.claude-opus-5-6-v1:0",
        "claude-opus-5-6[1m]",
        "claude-mythos-preview",
    ]) {
        expect(claudeAnthropicTraits(id), id).toEqual(modern);
    }
    for (const id of ["claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-4-6@20260205"]) {
        expect(claudeAnthropicTraits(id), id).toEqual(adaptive46);
    }
    for (const id of ["claude-opus-4-5-20251101", "claude-haiku-4-5-20251001", "claude-opus-4-1-20250805", "claude-opus-4-20250514", "claude-3-7-sonnet-20250219"]) {
        expect(claudeAnthropicTraits(id), id).toEqual(legacy);
    }
    for (const id of ["kimi-k3", "qwen3.5:9b", "gpt-5.6"]) {
        expect(claudeAnthropicTraits(id), id).toBeUndefined();
    }
});
