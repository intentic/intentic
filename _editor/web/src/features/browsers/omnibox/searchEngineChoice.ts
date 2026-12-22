import type { SearchEngine } from "@intentic/sandbox-contract/schemas/browsing";
import { computed, type ComputedRef, inject, type InjectionKey } from "vue";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { engineOf } from "./engines";

// Where a browser's searches go, read and set beside its history: the sandbox's own setting for the sandbox's browser, or
// whatever the caller provides (this computer's browser keeps its own, local/browser/).

export interface SearchEngineChoice {
    readonly engine: ComputedRef<SearchEngine>;
    readonly choose: (engine: SearchEngine) => void;
}

// `Symbol.for`: survives a hot reload of this module, as BROWSING_SOURCE's does.
export const SEARCH_ENGINE_CHOICE: InjectionKey<SearchEngineChoice> = Symbol.for(`intentic.search-engine-choice`);

const sandboxChoice = (): SearchEngineChoice => {
    const { settings, patch } = useSandboxSettings();
    return {
        engine: computed(() => engineOf(settings.value?.searchEngine)),
        choose: (engine) => {
            if (engine !== settings.value?.searchEngine) {
                patch({ searchEngine: engine });
            }
        },
    };
};

export const useSearchEngineChoice = (): SearchEngineChoice => inject(SEARCH_ENGINE_CHOICE, sandboxChoice, true);
