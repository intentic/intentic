import { byKind, kindsByName, takesKind } from "./model-kinds.js";

test("a list splits into the models a chat may pick, one nobody described among them, and the rest", () => {
    const { models, others } = byKind([{ id: "a" }, { id: "b", produces: ["decisions"] }, { id: "c", produces: ["text", "image"] }, { id: "d", produces: ["speech"] }]);
    expect([models.map((row) => row.id), others.map((row) => row.id)]).toEqual([["a", "c"], ["b", "d"]]);
});

test.each([
    ["models/gemini-embedding-001", ["embeddings"]],
    ["bge-reranker-v2-m3", ["rerank"]],
    ["gpt-4o-mini-transcribe", ["transcription"]],
    ["gpt-4o-mini-tts", ["speech"]],
    ["models/imagen-4.0-generate-001", ["image"]],
    ["models/veo-3.0-generate-001", ["video"]],
    ["gpt-realtime-2", ["audio"]],
    ["omni-moderation-latest", []],
    ["models/aqa", []],
    // A chat model that reads pictures, film or sound carries the same words in its name.
    ...["claude-opus-5-5", "llava-video-7b", "Qwen3-VL-8B-Instruct", "Llama-3.2-11B-Vision-Instruct", "LFM2-Audio-1.5B-chat"].map((id): [string, string[]] => [id, ["text"]]),
] as [string, string[]][])("%s gives back %p by its name", (id, kinds) => {
    expect(kindsByName(id)).toEqual(kinds);
});

test("a job takes a model that gives back any kind it accepts, and none of a kind this build never heard of", () => {
    expect(takesKind(["decisions", "text"], ["decisions", "speech"])).toBe(true);
    expect(takesKind(["text"], ["decisions"])).toBe(false);
    expect(takesKind(["text"], ["holograms"])).toBe(false);
});
