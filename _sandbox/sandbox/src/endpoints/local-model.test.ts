import { LOCAL_DECISION_MODELS, LOCAL_DECISION_WINDOW } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { type Capability, LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODELS, localModelChoice } from "@intentic/sandbox-contract/schemas/capabilities";
import { translatedEndpoints } from "./endpoint-translator.js";
import {
    endpointConfigOf,
    fitsAgentTurn,
    localModelEndpointConfig,
    localModelLabel,
    localModelPort,
    localModelSource,
    localModelWindow,
    localModelWindowLabel,
    mintsEndpointProvider,
} from "./local-model.js";

// Port and URL are pure functions of the id: the llama-server handler, the translator entry, and boot restore each
// re-derive them independently, so determinism is required.

test("the port is a pure function of the id, inside the band, and ids differ", () => {
    expect(localModelPort("qwen")).toBe(localModelPort("qwen"));
    for (const id of ["qwen", "llama", "coder", "a", "my-local-model"]) {
        const port = localModelPort(id);
        expect(port).toBeGreaterThanOrEqual(40100);
        expect(port).toBeLessThan(40500);
    }
    expect(localModelPort("qwen")).not.toBe(localModelPort("llama"));
});

test("the derived endpoint is loopback and openai-protocol by construction", () => {
    expect(localModelEndpointConfig("qwen")).toEqual({ baseUrl: `http://127.0.0.1:${localModelPort("qwen")}/v1`, protocol: "openai" });
});

test("endpointConfigOf answers for both endpoint-minting kinds and nothing else", () => {
    const endpoint: Capability = { id: "ollama", kind: "endpoint", config: { baseUrl: "https://x.example.com/v1", protocol: "anthropic" } };
    expect(endpointConfigOf(endpoint)).toEqual(endpoint.config);
    const local: Capability = {
        id: "qwen",
        kind: "localmodel",
        config: { model: "custom", context: "65536", url: "https://example.com/m.gguf" },
    };
    expect(endpointConfigOf(local)).toEqual(localModelEndpointConfig("qwen"));
    expect(endpointConfigOf({ id: "docker", kind: "docker", config: { gpu: "off" } })).toBeUndefined();
    expect(mintsEndpointProvider("endpoint")).toBe(true);
    expect(mintsEndpointProvider("localmodel")).toBe(true);
    expect(mintsEndpointProvider("mcp")).toBe(false);
});

// A curated pick carries its pinned commit and digest; a path typed by hand has nothing to be pinned against.
test("a Hugging Face path splits into repo + path for hub's downloadFile, cached by file name", () => {
    const curated = localModelChoice("unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf")!;
    expect(localModelSource({ model: curated.id, context: "65536" })).toEqual({
        repo: "unsloth/Qwen3.5-9B-GGUF",
        path: "Qwen3.5-9B-Q4_K_M.gguf",
        file: "Qwen3.5-9B-Q4_K_M.gguf",
        revision: curated.revision,
        sha256: curated.sha256,
    });
    expect(localModelSource({ model: "owner/repo/sub/dir/model.gguf", context: "65536" })).toEqual({
        repo: "owner/repo",
        path: "sub/dir/model.gguf",
        file: "model.gguf",
    });
});

// A branch moves under a card that did not; a digest that is not a sha256 would refuse every download of its file.
test("every curated pin is a commit and a sha256, never a branch", () => {
    for (const choice of [...LOCAL_MODELS, ...LOCAL_DECISION_MODELS]) {
        const source = localModelSource({ model: choice.id, context: "65536" });
        expect(source?.revision).toMatch(/^[0-9a-f]{40}$/);
        expect(source?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
});

test("the custom escape hatch takes the URL verbatim and keys the cache by its basename, query stripped", () => {
    expect(localModelSource({ model: "custom", context: "65536", url: "https://example.com/files/m.gguf?download=true" })).toEqual({
        url: "https://example.com/files/m.gguf?download=true",
        file: "m.gguf",
    });
});

// Undefined is a refusal the caller must word, not a fallback; no default model is substituted.
test("an unresolvable source is undefined: custom without a url, a path too short to name a file", () => {
    expect(localModelSource({ model: "custom", context: "65536" })).toBeUndefined();
    expect(localModelSource({ model: "custom", context: "65536", url: "   " })).toBeUndefined();
    expect(localModelSource({ model: "owner/repo", context: "65536" })).toBeUndefined();
    expect(localModelSource({ model: "just-a-name", context: "65536" })).toBeUndefined();
});

// Fixture includes an anthropic-protocol endpoint to prove it stays excluded, since the harness dials it directly.
test("a local model rides the translator list as its derived endpoint", () => {
    const capabilities: Capability[] = [
        { id: "qwen", kind: "localmodel", config: { model: "owner/repo/m.gguf", context: "65536" } },
        { id: "gateway", kind: "endpoint", config: { baseUrl: "https://x.example.com/v1", protocol: "anthropic" } },
        { id: "docker", kind: "docker", config: { gpu: "off" } },
    ];
    expect(translatedEndpoints(capabilities)).toEqual([{ id: "qwen", config: localModelEndpointConfig("qwen") }]);
});

test("the label is the file without its extension", () => {
    expect(localModelLabel({ model: "owner/repo/Qwen3.5-9B-Q4_K_M.gguf", context: "65536" })).toBe("Qwen3.5-9B-Q4_K_M");
    expect(localModelLabel({ model: "custom", context: "65536", url: "https://example.com/m.gguf" })).toBe("m");
});

test("a rung resolves to its own token count, a custom entry to the number typed", () => {
    const model = { model: "owner/repo/m.gguf" } as const;
    expect(localModelWindow({ ...model, context: "16384" })).toBe(16_384);
    expect(localModelWindow({ ...model, context: "131072" })).toBe(131_072);
    expect(localModelWindow({ ...model, context: "custom", contextTokens: 98_304 })).toBe(98_304);
});

// It reads whole questions in one batch the size of its window, so a larger one costs memory and gains nothing.
test("a decision model is served at its own window, whatever its card says", () => {
    expect(localModelWindow({ model: LOCAL_DECISION_MODELS[0]!.id, context: "65536" })).toBe(LOCAL_DECISION_WINDOW);
    expect(localModelWindow({ model: LOCAL_DECISION_MODELS[0]!.id, context: "custom", contextTokens: 8_192 })).toBe(LOCAL_DECISION_WINDOW);
});

// A form cannot submit this state; only a hand-edited manifest can, and the window falls back rather than refusing.
test("custom with no number falls back to the default rung", () => {
    expect(localModelWindow({ model: "owner/repo/m.gguf", context: "custom" })).toBe(Number(LOCAL_MODEL_WINDOW_DEFAULT));
});

// Never rounds: the label must stay checkable against the number actually chosen.
test("windows read as thousands, and an odd one keeps its digits", () => {
    expect(localModelWindowLabel(65_536)).toBe("64k");
    expect(localModelWindowLabel(16_384)).toBe("16k");
    expect(localModelWindowLabel(3_000)).toBe("3000");
});

test("the agent floor is the default rung: under it is quick-jobs territory", () => {
    expect(fitsAgentTurn(Number(LOCAL_MODEL_WINDOW_DEFAULT))).toBe(true);
    expect(fitsAgentTurn(131_072)).toBe(true);
    expect(fitsAgentTurn(32_768)).toBe(false);
});
