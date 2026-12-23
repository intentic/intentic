import { BookmarkTree } from "@intentic/sandbox-contract/schemas/bookmark-tree";
import type { BookmarkNode } from "@intentic/sandbox-contract/schemas/bookmarks";
import { OWN_BROWSING_PROFILE, parseSuggestions, SUGGEST_URL } from "@intentic/sandbox-contract/schemas/browsing";
import { computed, onBeforeUnmount, provide, type Ref, ref, shallowRef } from "vue";
import type { LocalBrowserHost } from "../../app/environments/localHost";
import { storedValue, storeValue } from "../../app/storage/browserStorage";
import { BOOKMARKS, type BookmarksHandle } from "../../features/browsers/bookmarks/useBookmarks";
import { BROWSING_SOURCE, type BrowsingSource } from "../../features/browsers/omnibox/browsingSource";
import { engineOf } from "../../features/browsers/omnibox/engines";
import { SEARCH_ENGINE_CHOICE, type SearchEngineChoice } from "../../features/browsers/omnibox/searchEngineChoice";

// WHAT THE BROWSER ON THIS COMPUTER REMEMBERS, kept by the app on this disk and by nobody else: provided in place of the
// sandbox's to the address bar, the history page and the bookmarks, which ask for each through a seam of its own.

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
            // allow(silent-catch): an engine that did not answer has nothing to add to what the history already offers.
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

export const localBookmarks = (
    host: Pick<LocalBrowserHost, `bookmarks` | `keepBookmarks`>,
): { readonly handle: BookmarksHandle; readonly read: () => Promise<void> } => {
    const nodes = shallowRef<readonly BookmarkNode[]>();
    const read = async (): Promise<void> => {
        nodes.value = new BookmarkTree(await host.bookmarks()).list();
    };
    // Read again before each change, so one made meanwhile in another window is kept.
    const change = async <Made>(what: string, make: (tree: BookmarkTree) => Made): Promise<Made | undefined> => {
        try {
            const tree = new BookmarkTree(await host.bookmarks());
            const made = make(tree);
            await host.keepBookmarks(tree.list());
            nodes.value = tree.list();
            return made;
        } catch (error) {
            console.warn(`bookmarks: ${what} failed`, error);
            return undefined;
        }
    };
    const handle: BookmarksHandle = {
        nodes: computed(() => nodes.value ?? []),
        loaded: computed(() => nodes.value !== undefined),
        add: (input) => change(`adding`, (tree) => tree.add(input, Date.now())),
        edit: async (id, edit) => void (await change(`editing`, (tree) => tree.edit(id, edit))),
        move: async (id, parent, index) => void (await change(`moving`, (tree) => tree.move(id, parent, index))),
        remove: async (id) => void (await change(`removing`, (tree) => tree.remove(id))),
    };
    return { handle, read };
};

/** Hands this computer's own history, bookmarks and search engine to every browser part drawn below the caller. */
export const provideLocalBrowsing = (
    host: LocalBrowserHost,
    isPrivate: () => boolean,
): {
    readonly engine: SearchEngineChoice;
    readonly bookmarks: BookmarksHandle;
    readonly icons: Readonly<Ref<ReadonlyMap<string, string>>>;
    readonly profile: string;
} => {
    const engine = engineChoice();
    const { handle, read } = localBookmarks(host);
    const follow = (): void => void read().catch((error: unknown) => console.warn(`bookmarks: could not be read`, error));
    follow();
    onBeforeUnmount(host.onBookmarks(follow));
    // Read once: a site met since has a tab open, or did, and that tab's own icon is the newer.
    const icons = shallowRef<ReadonlyMap<string, string>>(new Map());
    void host
        .icons()
        .then((kept) => (icons.value = kept))
        .catch((error: unknown) => console.warn(`browser: the sites' icons could not be read`, error));
    provide(BROWSING_SOURCE, sourceOf(host, isPrivate));
    provide(SEARCH_ENGINE_CHOICE, engine);
    provide(BOOKMARKS, handle);
    return { engine, bookmarks: handle, icons, profile: OWN_BROWSING_PROFILE };
};
