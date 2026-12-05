// A larger context window for a model on the owner's own Ollama. Ollama's OpenAI-compatible API cannot be told a window
// per request, so the way to one without touching the server's environment is a second model on that server: the same
// weights under a new name, with the window written into it. These are the windows offered and the name it gets, shared
// by the daemon route that makes it and the editor that offers it, so the two cannot disagree on either.

// 32k is the least an agent turn fits in; each step doubles what the server keeps in memory for the conversation.
export const WINDOW_RUNGS: readonly number[] = [32_768, 65_536, 131_072];

// A window under the first rung cannot hold an agent turn; that is the row the larger window is offered on.
export const SMALLEST_TURN_WINDOW = WINDOW_RUNGS[0]!;

// The two facts of a catalog row this reads; a row straight off the wire carries either as absent or undefined.
export interface WindowRow {
    readonly contextWindow?: number | undefined;
    readonly contextWindowMax?: number | undefined;
}

// The windows worth offering for one model: each rung capped at what the weights were trained for, kept only where it
// is both enough for a turn and more than the model has now. Empty for weights trained under the first rung, which no
// window can make large enough. An unknown maximum caps nothing: the server clamps to it at load.
export const windowRungsFor = (row: WindowRow): number[] => {
    const max = row.contextWindowMax ?? Number.POSITIVE_INFINITY;
    const capped = WINDOW_RUNGS.map((rung) => Math.min(rung, max));
    return [...new Set(capped)].filter((rung) => rung >= SMALLEST_TURN_WINDOW && rung > (row.contextWindow ?? 0));
};

// "64k" for 65,536: what a window is called on a button and in a model's name.
export const windowWord = (tokens: number): string => `${Math.round(tokens / 1024)}k`;

const DERIVED_SUFFIX = /-intentic-\d+k$/;

// The model a derived one was made from, or the id itself: so a copy of a copy is named after the original, not twice.
export const windowBaseOf = (id: string): string => id.replace(DERIVED_SUFFIX, "");

// `qwen3:32b` at 65,536 is `qwen3:32b-intentic-64k`: the tag grows a suffix, so it sorts beside its original.
export const derivedModelId = (base: string, tokens: number): string => `${windowBaseOf(base)}-intentic-${windowWord(tokens)}`;
