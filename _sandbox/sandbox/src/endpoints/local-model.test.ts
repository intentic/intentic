import { LOCAL_DECISION_MODELS, LOCAL_DECISION_WINDOW } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { localModelPort, localModelSource, localModelWindow } from "./local-model.js";

// The llama-server handler, the translator entry and the boot restore each derive the port again, across daemon
// versions too: a server adopted from the last daemon is on the port that one derived.
test("the port of an id never changes", () => {
    expect(["qwen", "llama"].map(localModelPort)).toEqual([40138, 40170]);
});

// A branch moves under a card that did not; a digest that is not a sha256 would refuse every download of its file.
test("every curated pick is pinned to a commit and a sha256; a typed path splits into repo, path and file, unpinned", () => {
    for (const choice of [...LOCAL_MODELS, ...LOCAL_DECISION_MODELS]) {
        expect(localModelSource({ model: choice.id, context: "65536" })).toMatchObject({
            revision: expect.stringMatching(/^[0-9a-f]{40}$/),
            sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
    }
    expect(localModelSource({ model: "owner/repo/sub/dir/model.gguf", context: "65536" })).toEqual({ repo: "owner/repo", path: "sub/dir/model.gguf", file: "model.gguf" });
});

// Undefined is a refusal the caller must word, not a fallback; no default model is substituted.
test("a custom URL is taken verbatim and cached by its basename; one that names no file resolves to nothing", () => {
    const url = "https://example.com/files/m.gguf?download=true";
    expect(localModelSource({ model: "custom", context: "65536", url })).toEqual({ url, file: "m.gguf" });
    expect(localModelSource({ model: "custom", context: "65536", url: "   " })).toBeUndefined();
    expect(localModelSource({ model: "owner/repo", context: "65536" })).toBeUndefined();
});

test("a decision model is served at its own window whatever its card says, and custom with no number at the default", () => {
    expect(localModelWindow({ model: LOCAL_DECISION_MODELS[0]!.id, context: "custom", contextTokens: 8_192 })).toBe(LOCAL_DECISION_WINDOW);
    expect(localModelWindow({ model: "owner/repo/m.gguf", context: "custom", contextTokens: 98_304 })).toBe(98_304);
    // Only a hand-edited manifest can say this.
    expect(localModelWindow({ model: "owner/repo/m.gguf", context: "custom" })).toBe(Number(LOCAL_MODEL_WINDOW_DEFAULT));
});
