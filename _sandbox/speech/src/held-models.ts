import type { SpeechModelInfo } from "@intentic/sandbox-contract/schemas/speech";
import type { ModelStore } from "./model-store.js";

// The speech models as a page lists them, from either store: dictation's (transcribe.ts) and the voices' (voice/voice.ts).

export interface ListedModel<Model extends { readonly id: string }> extends Pick<SpeechModelInfo, "use" | "name" | "languages" | "bytes"> {
    readonly model: Model;
    // Listed before it was ever fetched: what a sandbox hears or speaks with unless a language asks for another.
    readonly always?: true;
}

/** Why a model was not removed. */
export type ModelRemovalRefusal = "unknown" | "built-in" | "in-use";

export const modelInfos = async <Model extends { readonly id: string }>(store: ModelStore<Model>, listed: readonly ListedModel<Model>[]): Promise<readonly SpeechModelInfo[]> => {
    const infos = await Promise.all(
        listed.map(async ({ model, always, use, name, languages, bytes }): Promise<readonly SpeechModelInfo[]> => {
            const found = await store.state(model);
            if (found.state === "absent" && always !== true) {
                return [];
            }
            const info: SpeechModelInfo = { id: model.id, use, name, languages: [...languages], bytes, state: found.state };
            switch (found.state) {
                case "downloading":
                    return [{ ...info, received: found.received }];
                case "failed":
                    return [{ ...info, error: found.error }];
                case "ready":
                    return [found.baked === true ? { ...info, builtIn: true } : info];
                case "absent":
                    return [info];
            }
        }),
    );
    return infos.flat();
};

/** Removes one by its id, unless it is not this store's, came with the image, or `inUse` says something runs on it. */
export const removeListed = async <Model extends { readonly id: string }>(
    store: ModelStore<Model>,
    listed: readonly ListedModel<Model>[],
    id: string,
    inUse: (model: Model) => boolean,
): Promise<ModelRemovalRefusal | undefined> => {
    const model = listed.find((entry) => entry.model.id === id)?.model;
    if (model === undefined) {
        return "unknown";
    }
    const found = await store.state(model);
    if (found.state === "ready" && found.baked === true) {
        return "built-in";
    }
    if (inUse(model)) {
        return "in-use";
    }
    await store.remove(model);
    return undefined;
};
