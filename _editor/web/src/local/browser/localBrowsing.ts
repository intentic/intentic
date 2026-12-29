import { OWN_BROWSING_PROFILE, parseSuggestions, SUGGEST_URL } from "@intentic/sandbox-contract/schemas/browsing";
import { computed, provide, type Ref, ref, shallowRef } from "vue";
import type { LocalBrowserHost } from "../../app/environments/localHost";
import { storedValue, storeValue } from "../../app/storage/browserStorage";
import { BROWSING_SOURCE, type BrowsingSource } from "../../features/browsers/omnibox/browsingSource";
import { engineOf } from "../../features/browsers/omnibox/engines";
import { SEARCH_ENGINE_CHOICE, type SearchEngineChoice } from "../../features/browsers/omnibox/searchEngineChoice";

// WHAT THE BROWSER ON THIS COMPUTER REMEMBERS, kept by the app on this disk and by nobody else: provided in place of the
// sandbox's to the address bar, the history and what else searches the web, which ask for each through a seam of its own.

const ENGINE_KEY = `intentic-local-browser-engine`;

const sourceOf = (host: LocalBrowserHost, isPrivate: () => boolean): BrowsingSource => ({
    history: (_profile, since) => host.history(since),
    forget: ({ forget }) => host.forget(forget),
    suggest: async (q, engine) => {
        // What is typed in a private window goes to the search engine when it is sent, not letter by letter.
        if (isPrivate()) {
            return { q, suggestions: [] };
        }
        try {
            return { q, suggestions: parseSuggestions(await host.suggest(SUGGEST_URL[engine](q))) };
        } catch {
            // an engine that did not answer has nothing to add to what the history already offers.
            return { q, suggestions: [] };
        }
    },
});

const engineChoice = (): SearchEngineChoice => {
    const kept = ref(storedValue(ENGINE_KEY));
    return {
        engine: computed(() => engineOf(kept.value)),
        choose: (engine) => {
            kept.value = engine;
            storeValue(ENGINE_KEY, engine);
        },
    };
};

/** Hands this computer's own history and search engine to every browser part drawn below the caller. */
export const provideLocalBrowsing = (
    host: LocalBrowserHost,
    isPrivate: () => boolean,
): {
    readonly engine: SearchEngineChoice;
    readonly icons: Readonly<Ref<ReadonlyMap<string, string>>>;
    readonly profile: string;
} => {
    const engine = engineChoice();
    // Read once: a site met since has a tab open, or did, and that tab's own icon is the newer.
    const icons = shallowRef<ReadonlyMap<string, string>>(new Map());
    void host
        .icons()
        .then((kept) => (icons.value = kept))
        .catch((error: unknown) => console.warn(`browser: the sites' icons could not be read`, error));
    provide(BROWSING_SOURCE, sourceOf(host, isPrivate));
    provide(SEARCH_ENGINE_CHOICE, engine);
    return { engine, icons, profile: OWN_BROWSING_PROFILE };
};
