import type { WindowGates } from "../../schemas/providers/allowances.js";

// Which models a window gates, matched the one way every judgement and every reader matches them: a window names models
// as words ("opus", "claude", "gemini"), and a model is gated where those words appear, whole and in order, in its id or
// its label.

export interface ModelRef {
    // Wire model id.
    readonly id: string;
    // Display name, when available; matched too, since the tier word may be in either id or label.
    readonly label?: string | undefined;
}

// Splits into lowercase alnum words for whole-word matching: a substring test would match "opus" inside a word that
// merely contains it.
export const wordsOf = (text: string): readonly string[] =>
    text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

// Whether `needle` appears as a contiguous run of whole words within `words`.
export const runOfWords = (words: readonly string[], needle: readonly string[]): boolean =>
    needle.length > 0 && words.some((_, at) => needle.every((word, index) => words[at + index] === word));

export const nameMatches = (name: string, model: ModelRef): boolean => {
    // Codex names the GPT 6 Astra allowance by its major release even when the catalog lists gpt-6.3-astra.
    // Keep a gate naming a specific minor release specific to it.
    if (name === "gpt-6-astra" && /^gpt-6\.\d+-astra$/iu.test(model.id)) {
        return true;
    }
    const needle = wordsOf(name);
    return runOfWords(wordsOf(model.id), needle) || (model.label !== undefined && runOfWords(wordsOf(model.label), needle));
};

export const gatesModel = (gates: WindowGates, model: ModelRef): boolean =>
    gates === "all" ? true : gates === "none" ? false : gates.models.some((name) => nameMatches(name, model));

// The models a window names, normalised for comparison; none for an account-wide (`all`) or non-gating (`none`) one.
const namedGateModels = (gates: WindowGates): string[] | undefined =>
    gates === "all" || gates === "none" ? undefined : [...new Set(gates.models.map((name) => wordsOf(name).join(" ")).filter(Boolean))].toSorted();

// Whether two windows gate the exact same set of models, regardless of case or listing order.
export const sameGates = (left: WindowGates, right: WindowGates): boolean => {
    if (left === right) {
        return true;
    }
    const leftModels = namedGateModels(left);
    const rightModels = namedGateModels(right);
    if (leftModels === undefined || rightModels === undefined) {
        return false;
    }
    return leftModels.length === rightModels.length && leftModels.every((name, index) => name === rightModels[index]);
};
