import type { Ask, AskSource, Disposable } from "@intentic/extension-api";
import { shallowRef } from "vue";

/* THE ASKS' EXTENSION SOURCES (2026-12-19): what each extension handed `api.asks.register`, read by the Asks page, its
   tile's badge and the rail that hides each source's own view. The host's own asks (needs, parked turns, held wakes,
   access requests, extensions waiting) are read from its own stores (useAsks.ts), not registered here. */

export interface RegisteredAskSource {
    // The extension's id, as views are owned (registry.ts).
    readonly owner: string;
    readonly source: AskSource;
}

// allow(module-state): the sources the extensions registered, retired by whoever registered them, like the view registry
const registered = shallowRef<readonly RegisteredAskSource[]>([]);

/** A source joins Asks; registering one view's source again replaces it, as a view's registration does. */
export const registerAskSource = (owner: string, source: AskSource): Disposable => {
    const entry: RegisteredAskSource = { owner, source };
    const others = registered.value.filter((existing) => !(existing.owner === owner && existing.source.view === source.view));
    registered.value = [...others, entry];
    return {
        dispose: (): void => {
            registered.value = registered.value.filter((existing) => existing !== entry);
        },
    };
};

export const askSources = (): readonly RegisteredAskSource[] => registered.value;

/** Whether a view is a source's detail, reached from the Asks page rather than a tile of its own. Reactive. */
export const asksClaim = (owner: string, view: string): boolean =>
    registered.value.some((entry) => entry.owner === owner && entry.source.view === view);

// A source whose read throws costs its own asks, not the page: the same containment a view's badge gets.
export const asksOf = (entry: RegisteredAskSource): readonly Ask[] => {
    try {
        return entry.source.asks();
    } catch (error) {
        console.error(`extension ${entry.owner}: asks() failed`, error);
        return [];
    }
};
