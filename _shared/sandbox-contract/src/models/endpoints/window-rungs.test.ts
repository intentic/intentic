import { derivedModelId, windowBaseOf, windowRungsFor } from "./window-rungs.js";

// The daemon makes only what this offers, so a rung wrongly kept here is a model written onto the owner's server that is
// no larger than the one it copies.
test.each([
    ["up to what the weights were trained for", 4_096, 131_072, [32_768, 65_536, 131_072]],
    // 64k and 128k both cap at 40,960: one rung, not two of the same.
    ["the maximum itself as the top rung, once", 4_096, 40_960, [32_768, 40_960]],
    ["every rung under an unknown maximum, which the server clamps at load", 4_096, undefined, [32_768, 65_536, 131_072]],
    ["only what is larger than the window it has", 32_768, 131_072, [65_536, 131_072]],
    ["nothing where it has them all", 131_072, 131_072, []],
    ["nothing where the weights hold no turn", 4_096, 8_192, []],
])("offers %s", (_name, contextWindow, contextWindowMax, rungs) => {
    expect(windowRungsFor({ contextWindow, contextWindowMax })).toEqual(rungs);
});

test("a copy is named after its original and its window, and a copy of a copy after the original", () => {
    expect(derivedModelId("qwen3:32b", 40_960)).toBe("qwen3:32b-intentic-40k");
    expect(derivedModelId("qwen3:32b-intentic-64k", 32_768)).toBe("qwen3:32b-intentic-32k");
    // A name that only looks alike is left whole.
    expect(windowBaseOf("intentic-32k-tuned:latest")).toBe("intentic-32k-tuned:latest");
});
