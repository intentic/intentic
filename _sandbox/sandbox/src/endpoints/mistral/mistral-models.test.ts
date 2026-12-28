import { mistralLevels, mistralRows } from "./mistral-models.js";

// Mistral's list as `GET /v1/models` sends it: one entry per id, a model's aliases beside it as entries of their own.
interface Listed {
    readonly name?: string;
    readonly window?: number;
    readonly type?: string;
    readonly deprecation?: string;
    readonly capabilities?: Readonly<Record<string, boolean>>;
}
const listed = (id: string, { name = id, window = 262_144, type = "base", deprecation, capabilities = {} }: Listed = {}) => ({
    id,
    object: "model",
    owned_by: "mistralai",
    name,
    type,
    max_context_length: window,
    deprecation: deprecation ?? null,
    capabilities: { completion_chat: true, function_calling: true, reasoning: false, vision: true, audio_transcription: false, ...capabilities },
});
const LARGE = { name: "mistral-large-4-0", window: 1_048_576, capabilities: { reasoning: true } };
const rowsOf = (...data: readonly unknown[]) => mistralRows({ object: "list", data });
const rowOf = (entry: unknown) => rowsOf(entry)[0];

test("a model is one row, its other ids folded into it and each still runnable as itself", () => {
    const rows = rowsOf(listed("mistral-large-latest", LARGE), listed("mistral-large-4", LARGE), listed("mistral-large-4-0", LARGE));
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.foldedInto === undefined)).toEqual({
        id: "mistral-large-4-0",
        label: "mistral-large-4-0",
        contextWindow: 1_048_576,
        contextWindowSource: "reported",
        acceptsImages: true,
        efforts: ["low", "medium", "high"],
        badges: ["reasoning"],
    });
    expect(rows.filter((row) => row.foldedInto !== undefined).map((row) => [row.id, row.foldedInto, row.efforts])).toEqual([
        ["mistral-large-4", "mistral-large-4-0", ["low", "medium", "high"]],
        ["mistral-large-latest", "mistral-large-4-0", ["low", "medium", "high"]],
    ]);
});

test("a model listed under other ids alone stands under the one that will not move", () => {
    const rows = rowsOf(listed("mistral-next-latest", { name: "mistral-next-1-0" }), listed("mistral-next-1", { name: "mistral-next-1-0" }));
    expect(rows.map((row) => [row.id, row.foldedInto])).toEqual(expect.arrayContaining([["mistral-next-1", undefined], ["mistral-next-latest", "mistral-next-1"]]));
});

test("a fine-tune keeps a row of its own beside the model it was tuned from", () => {
    const tuned = "ft:mistral-small-2603:abc:20261201:1";
    const rows = rowsOf(listed("mistral-small-2603"), listed(tuned, { name: "mistral-small-2603", type: "fine-tuned" }));
    expect(rows.find((row) => row.id === tuned)?.foldedInto).toBeUndefined();
});

// `none` is not a level anybody picks, so a row leaves it out and what is sent keeps it.
test.each([
    ["mistral-large-4-0", ["low", "medium", "high"], ["low", "medium", "high"]],
    ["mistral-small-2603", ["high"], ["none", "high"]],
    ["mistral-medium-2604", ["high"], ["none", "high"]],
    ["mistral-5-0-flash", ["low", "high", "max"], ["low", "high", "max"]],
    ["zai-glm-5-3-flash", ["low", "high", "max"], ["low", "high", "max"]],
    ["zai-glm-5-4", ["low", "high", "max"], ["low", "high", "max"]],
    ["deepseek-v4-1-flash-1017", ["low", "high", "max"], ["none", "low", "high", "max"]],
    // One nobody has read the levels of yet: it reasons, at Mistral's own default.
    ["mistral-large-5-0", undefined, []],
])("%s offers %j and is sent %j", (id, offered, sent) => {
    const row = rowOf(listed(id, { capabilities: { reasoning: true } }));
    expect(row?.badges).toEqual(["reasoning"]);
    expect(row?.efforts).toEqual(offered);
    expect(row === undefined ? undefined : mistralLevels(row)).toEqual(sent);
});

test("a model that does not reason is sent no level, whatever it is called", () => {
    const row = rowOf(listed("mistral-small-2603"));
    expect(row).toEqual({ id: "mistral-small-2603", label: "mistral-small-2603", contextWindow: 262_144, contextWindowSource: "reported", acceptsImages: true });
    expect(mistralLevels({ id: "mistral-small-2603" })).toEqual([]);
});

test("an alias of a model is sent that model's levels", () => {
    expect(mistralLevels({ id: "magistral-medium-latest", foldedInto: "mistral-medium-2604", badges: ["reasoning"] })).toEqual(["none", "high"]);
});

test("what holds no chat is told apart by what it gives back, and one that calls no tools keeps to quick jobs", () => {
    const silent = { completion_chat: false, function_calling: false, vision: false };
    expect(rowOf(listed("mistral-embed", { capabilities: silent }))?.produces).toEqual(["embeddings"]);
    expect(rowOf(listed("voxtral-mini-2602", { capabilities: { ...silent, audio_transcription: true } }))?.produces).toEqual(["transcription"]);
    // Its voices take a request of Mistral's own, so none is offered as one to read aloud with.
    expect(rowOf(listed("voxtral-mini-tts-2603", { capabilities: silent }))?.produces).toEqual([]);
    expect(rowOf(listed("mistral-moderation-2603", { capabilities: silent }))?.produces).toEqual([]);
    expect(rowOf(listed("mistral-chat-only", { capabilities: { function_calling: false } }))).toMatchObject({ helperOnly: "no-tool-calls" });
});

test("a model on its way out stands last, and a year in an id is no version", () => {
    const rows = rowsOf(
        listed("mistral-large-2512", { deprecation: "2027-01-31T12:00:00Z" }),
        listed("mistral-large-2411"),
        listed("mistral-large-2607"),
        listed("mistral-large-4-0", LARGE),
    );
    expect(rows.map((row) => row.id)).toEqual(["mistral-large-4-0", "mistral-large-2607", "mistral-large-2411", "mistral-large-2512"]);
});

test("a field in a shape nobody knows costs that field alone, and an answer that is no list lists nothing", () => {
    expect(rowsOf({ id: "mistral-small-2603", name: 7, max_context_length: "lots", capabilities: { completion_chat: true, vision: "yes", reasoning: true } }, { name: "no id" }, 4)).toEqual([
        { id: "mistral-small-2603", label: "mistral-small-2603", efforts: ["high"], badges: ["reasoning"] },
    ]);
    expect(rowsOf({ id: "ministral-8b-2512" })).toEqual([{ id: "ministral-8b-2512", label: "ministral-8b-2512" }]);
    expect(mistralRows({ detail: "Invalid API Key" })).toEqual([]);
    expect(mistralRows(undefined)).toEqual([]);
});
