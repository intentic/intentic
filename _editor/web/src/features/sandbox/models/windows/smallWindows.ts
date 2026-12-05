import { derivedModelId, SMALLEST_TURN_WINDOW, windowRungsFor } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";

// Which of a connected Ollama's models cannot hold an agent turn, and what can be done about each from here: the
// windows a copy of it can still be made with, and the copies already made. Read off the daemon's catalog rows, which
// say who serves a model, the window it runs or will run with, and what its weights could take.

export interface SmallWindow {
    readonly id: string;
    readonly label: string;
    // What it is served with now, or will be once it loads.
    readonly window: number;
    // The windows a copy can still be made with, smallest first.
    readonly rungs: readonly number[];
    // The copies already on the server, by the window each was given: what to pick in a chat instead.
    readonly copies: readonly { readonly id: string; readonly tokens: number }[];
}

// Only Ollama's: its window is the one a second model can change (models/endpoints/window-rungs.ts). Weights trained under the
// smallest window a turn fits in are left out, since no copy of them helps. In the order of their names, which a press
// does not change: a row that moved once its copy was made would move from under the pointer that made it.
export const smallWindows = (models: readonly Model[]): SmallWindow[] => {
    // Ollama lists an untagged name as `name:latest`, so a copy is found under either.
    const listed = new Map(models.flatMap((model) => [[model.id, model.id] as const, [model.id.replace(/:latest$/, ``), model.id] as const]));
    return models
        .flatMap((model) => {
            if (model.servedBy !== `ollama` || model.contextWindow === undefined || model.contextWindow >= SMALLEST_TURN_WINDOW) {
                return [];
            }
            const offered = windowRungsFor(model).map((tokens) => ({ tokens, id: listed.get(derivedModelId(model.id, tokens)) }));
            if (offered.length === 0) {
                return [];
            }
            return [
                {
                    id: model.id,
                    label: model.label,
                    window: model.contextWindow,
                    rungs: offered.filter((rung) => rung.id === undefined).map((rung) => rung.tokens),
                    copies: offered.flatMap((rung) => (rung.id === undefined ? [] : [{ id: rung.id, tokens: rung.tokens }])),
                },
            ];
        })
        .toSorted((left, right) => left.id.localeCompare(right.id));
};
