import { humanizeModelId, lineLabelOf, shortLineLabel, shortModelLabel } from "./model-label.js";

test.each([
    ["gpt-oss-120b-medium", "GPT OSS 120b Medium"],
    ["gemini-3.1-pro-low", "Gemini 3.1 Pro Low"],
    // A version spelled across segments reads as the version a person says.
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["qwen-2-5-72b", "Qwen 2.5 72b"],
    // A release stamp is dropped, a build number the vendor spelled as its own is not.
    ["claude-haiku-4-5-20251001", "Claude Haiku 4.5"],
    ["claude-3-5-sonnet-2024-10-22", "Claude 3.5 Sonnet"],
    ["grok-4.20-0309-reasoning", "Grok 4.20 0309 Reasoning"],
])("the id %s reads as %s", (id, label) => {
    expect(humanizeModelId(id)).toBe(label);
});

test.each([
    ["Claude Opus 5.6", "Claude Opus"],
    ["GPT-6.3-Astra", "GPT Astra"],
    ["Kimi K3.1 Pro", "Kimi Pro"],
    ["Gemini 3.1 Flash-Lite", "Gemini Flash-Lite"],
    // A size is not a version, and a name that is all version is still a name.
    ["GPT-OSS 120B", "GPT-OSS 120B"],
    ["o3", "o3"],
])("the line %s is a release of is called %s", (label, line) => {
    expect(lineLabelOf(label)).toBe(line);
});

test.each([
    ["Claude Opus 5.6", "Opus 5.6"],
    ["Kimi K3.1 Pro", "K3.1 Pro"],
    ["KIMI-K3", "K3"],
    ["Gemini Helium", "Helium"],
    ["Gemini Helium (High)", "Helium (High)"],
    ["Muse Spark 1.3", "Spark 1.3"],
])("%s is drawn as %s", (label, short) => {
    expect(shortModelLabel(label)).toBe(short);
});

// Without its maker's word each of these is a version, or a word any maker uses.
test.each([
    ...["Gemini 3.8 Flash", "Gemini 4 Neon", "Gemini Pro Agent", "Gemini Flash-Lite", "Claude 3.5 Sonnet", "GPT-6.3-Astra", "GPT-OSS 120B"],
    ...["GLM-5.3-Flash", "Grok 4.7", "Grok Code Fast 1", "Claude Code", "Kimi Code", "Kimi CLI", "Kimi"],
    // An id somebody typed, and a model no maker here signs.
    ...["claude-opus-5-6", "Qwen3 Coder"],
])("%s keeps its whole name", (label) => {
    expect(shortModelLabel(label)).toBe(label);
});

test.each([
    ["Claude Opus 5.6", "Opus"],
    ["Gemini 4 Neon", "Neon"],
    ["Gemini Helium", "Helium"],
    ["GPT-6.3-Astra", "Astra"],
    ["Kimi K3.1 Pro", "Kimi Pro"],
    ["Kimi K3", "Kimi"],
])("the line of %s is drawn as %s", (label, line) => {
    expect(shortLineLabel(label)).toBe(line);
});
