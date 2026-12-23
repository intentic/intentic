// What a model gives back, in the words OpenRouter publishes (`architecture.output_modalities`) and llama.cpp repeats: a
// chat model writes text, a decision model answers typed questions with a probability per option and writes nothing, and
// others draw, speak, transcribe or embed. A provider may serve several kinds from one connection, and each is asked on an
// API of its own: a decision model answers a chat request with a 501. So every list a chat picks from holds the models
// that write text and nothing else, the rest are served beside it (ModelsSchema `others`), and a job says which kinds it
// takes (model-roles.ts `accepts`).

export const MODEL_KINDS = ["text", "decisions", "image", "video", "speech", "transcription", "audio", "embeddings", "rerank"] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

// A model as this module reads one: a catalog row, or anything else carrying what its server said. A bare string, not the
// list above, since a server may name a kind this build has not heard of.
export interface Producing {
    readonly produces?: readonly string[] | undefined;
}

const TEXT: readonly string[] = ["text"];

/** What a model gives back; one whose server said nothing writes text, which is all a model list meant before kinds. */
export const kindsOf = (model: Producing): readonly string[] => model.produces ?? TEXT;

export const makes = (model: Producing, kind: ModelKind): boolean => kindsOf(model).includes(kind);

// By name, for the vendors that publish ids alone. First match wins; the media words are read after the four that name a
// kind outright, since a chat model that takes pictures or sound says so in its name too (`LLaVA-Video-7B`).
const NAMED: readonly (readonly [RegExp, readonly ModelKind[]])[] = [
    [/embed/i, ["embeddings"]],
    [/rerank/i, ["rerank"]],
    [/whisper|transcribe|(?:^|[-_/])asr(?:-|$)/i, ["transcription"]],
    [/tts|text-to-speech/i, ["speech"]],
    // Neither writes prose nor makes anything this sandbox asks for: classifiers, segmenters, page readers, and Google's
    // grounded answers.
    [/moderation|vision-only|(?:^|[-_/])(?:sam|ocr)(?:-|$)|(?:^|\/)aqa$/i, []],
];
const TAKES_MEDIA = /llama|llava|(?:^|[-_/.])(?:vl|chat|instruct)(?:[-_.]|$)/i;
const MEDIA: readonly (readonly [RegExp, readonly ModelKind[]])[] = [
    [/image|imagen|dall-e|cogview|nano-banana/i, ["image"]],
    [/video|(?:^|[-_/])veo(?:-|$)/i, ["video"]],
    [/audio|voice|realtime|lyria/i, ["audio"]],
];

/** What an id says its model gives back, for a list that says nothing else; `["text"]` where the name says nothing. */
export const kindsByName = (id: string): readonly string[] =>
    (NAMED.find(([pattern]) => pattern.test(id)) ?? (TAKES_MEDIA.test(id) ? undefined : MEDIA.find(([pattern]) => pattern.test(id))))?.[1] ?? TEXT;

/** Whether a bare id names a model that writes text, which is what a chat may pick. */
export const writesTextByName = (id: string): boolean => kindsByName(id).includes("text");

export interface ByKind<T> {
    readonly models: T[];
    readonly others: T[];
}

/** A list as it is served: the models that write text, and the rest beside them, each in the order it came. */
export const byKind = <T extends Producing>(rows: readonly T[]): ByKind<T> => ({
    models: rows.filter((row) => makes(row, "text")),
    others: rows.filter((row) => !makes(row, "text")),
});

/** Whether a job that takes `accepts` can be done by a model giving back `kinds`. */
export const takesKind = (accepts: readonly ModelKind[], kinds: readonly string[]): boolean => accepts.some((kind) => kinds.includes(kind));
