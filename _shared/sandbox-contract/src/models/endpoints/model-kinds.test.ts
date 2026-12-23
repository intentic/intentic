import { byKind, kindsByName, kindsOf, makes, takesKind, writesTextByName } from "./model-kinds.js";

test("a model nobody described writes text, which is all a model list meant before kinds", () => {
    expect(kindsOf({})).toEqual(["text"]);
    expect(makes({}, "decisions")).toBe(false);
    expect(makes({ produces: ["text", "decisions"] }, "decisions")).toBe(true);
});

test("a list splits into the models a chat may pick and the rest, each in the order it came", () => {
    const rows = [{ id: "a" }, { id: "b", produces: ["decisions"] }, { id: "c", produces: ["text", "image"] }, { id: "d", produces: ["speech"] }];
    const { models, others } = byKind(rows);
    expect(models.map((row) => row.id)).toEqual(["a", "c"]);
    expect(others.map((row) => row.id)).toEqual(["b", "d"]);
});

test.each([
    ["text-embedding-4-large", ["embeddings"]],
    ["models/gemini-embedding-001", ["embeddings"]],
    ["bge-reranker-v2-m3", ["rerank"]],
    ["whisper-large-v3-turbo", ["transcription"]],
    ["gpt-4o-mini-transcribe", ["transcription"]],
    ["gpt-4o-mini-tts", ["speech"]],
    ["models/imagen-4.0-generate-001", ["image"]],
    ["dall-e-3", ["image"]],
    ["models/veo-3.0-generate-001", ["video"]],
    ["gpt-realtime-2", ["audio"]],
    ["omni-moderation-latest", []],
    ["models/aqa", []],
])("%s is known by its name", (id, kinds) => {
    expect(kindsByName(id)).toEqual(kinds);
    expect(writesTextByName(id)).toBe(false);
});

// A chat model that reads pictures, film or sound carries the same words in its name.
test.each(["claude-opus-5-5", "gpt-5.6", "llava-video-7b", "Qwen3-VL-8B-Instruct", "Llama-3.2-11B-Vision-Instruct", "LFM2-Audio-1.5B-chat", "qwen3:32b"])("%s writes text", (id) => {
    expect(kindsByName(id)).toEqual(["text"]);
});

test("a job takes a model that gives back any of the kinds it accepts, whatever else the model does", () => {
    expect(takesKind(["decisions", "text"], ["decisions"])).toBe(true);
    expect(takesKind(["text"], ["decisions"])).toBe(false);
    expect(takesKind(["image"], ["text", "image"])).toBe(true);
    // A kind this build never heard of fits no job here.
    expect(takesKind(["text"], ["holograms"])).toBe(false);
});
