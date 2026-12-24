import { hostPresets, localModelMemorySummary, matchHostPreset } from "./previews";

/* The sentences the forms say back. Each is the actual thing being agreed to, so what it claims is pinned. */

test(`matches the switches back to the preset they spell`, () => {
    for (const preset of hostPresets()) {
        expect(matchHostPreset(preset.grants)).toBe(preset.key);
    }
    // A hand-tuned mix is nobody's preset, and must not claim to be one.
    expect(matchHostPreset({ shell: `on`, write: `on`, screen: `off`, control: `off`, sandboxes: `off` })).toBeUndefined();
});

test(`does the local model's RAM sum so the reader doesn't`, () => {
    expect(localModelMemorySummary({ model: `unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`, context: `65536` })).toBe(
        `≈ 5.3 GB weights + 4 GB window: needs 9.3 GB of free RAM.`,
    );
    expect(localModelMemorySummary({ model: `unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`, context: `custom`, contextTokens: `98304` })).toBe(
        `≈ 5.3 GB weights + 6 GB window: needs 11 GB of free RAM.`,
    );
    // A custom GGUF has no known weight: no figure beats a wrong one.
    expect(localModelMemorySummary({ model: `custom`, context: `65536` })).toBeUndefined();
});
