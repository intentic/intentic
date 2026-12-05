import { derivedModelId, windowBaseOf, windowRungsFor, windowWord } from "./window-rungs.js";

// The windows a copy of an Ollama model is offered with, and what the copy is called. The daemon makes only what this
// offers and the editor draws only what this offers, so a rung wrongly kept here is a model written onto the owner's
// server that is no larger than the one it copies.

test("each rung is offered up to what the weights were trained for, which is then the top one", () => {
    expect(windowRungsFor({ contextWindow: 4_096, contextWindowMax: 131_072 })).toEqual([32_768, 65_536, 131_072]);
    // 64k and 128k both cap at 40,960: one rung, not two of the same.
    expect(windowRungsFor({ contextWindow: 4_096, contextWindowMax: 40_960 })).toEqual([32_768, 40_960]);
    // An unknown maximum caps nothing: the server clamps at load.
    expect(windowRungsFor({ contextWindow: 4_096 })).toEqual([32_768, 65_536, 131_072]);
});

test("nothing is offered that is not larger than the window the model has, or too small for a turn", () => {
    expect(windowRungsFor({ contextWindow: 32_768, contextWindowMax: 131_072 })).toEqual([65_536, 131_072]);
    expect(windowRungsFor({ contextWindow: 131_072, contextWindowMax: 131_072 })).toEqual([]);
    // Weights trained for 8k: no copy of them holds a turn.
    expect(windowRungsFor({ contextWindow: 4_096, contextWindowMax: 8_192 })).toEqual([]);
});

test("a copy is named after its original and its window, and a copy of a copy after the original", () => {
    expect(windowWord(65_536)).toBe("64k");
    expect(windowWord(40_960)).toBe("40k");
    expect(derivedModelId("qwen3:32b", 65_536)).toBe("qwen3:32b-intentic-64k");
    expect(derivedModelId("qwen3:32b-intentic-64k", 32_768)).toBe("qwen3:32b-intentic-32k");
    expect(windowBaseOf("qwen3:32b-intentic-64k")).toBe("qwen3:32b");
    // A name that only looks alike is left whole.
    expect(windowBaseOf("intentic-32k-tuned:latest")).toBe("intentic-32k-tuned:latest");
});
