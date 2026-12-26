import { humanizeModelId, lineLabelOf } from "./model-label.js";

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
