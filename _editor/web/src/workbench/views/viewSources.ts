import type { Disposable } from "@intentic/extension-api";
import { shallowRef } from "vue";

export interface RegisteredSource<S> {
    // The extension's id, as views are owned (registry.ts).
    readonly owner: string;
    readonly source: S;
}

export interface ViewSources<S> {
    /** Registering one view's source again replaces it, as a view's registration does. */
    readonly register: (owner: string, source: S) => Disposable;
    readonly all: () => readonly RegisteredSource<S>[];
    /** Whether a view is a source's detail, reached from the page's rows rather than a tile of its own. Reactive. A source
     *  that keeps its tile (`ownTile`) hands over rows alone. */
    readonly claims: (owner: string, view: string) => boolean;
}

/** What each extension handed one place (the Inbox, the board's Attention lane) to list, retired by whoever registered it. */
export const viewSources = <S extends { readonly view?: string | undefined; readonly ownTile?: boolean | undefined }>(): ViewSources<S> => {
    const registered = shallowRef<readonly RegisteredSource<S>[]>([]);
    const claims = (owner: string, view: string): boolean => registered.value.some((entry) => entry.owner === owner && entry.source.view === view && entry.source.ownTile !== true);
    return {
        register: (owner, source) => {
            const entry: RegisteredSource<S> = { owner, source };
            registered.value = [...registered.value.filter((held) => !(held.owner === owner && held.source.view === source.view)), entry];
            return {
                dispose: () => {
                    registered.value = registered.value.filter((held) => held !== entry);
                },
            };
        },
        all: () => registered.value,
        claims,
    };
};

/** One source's rows; a read that throws costs its own rows, not the page: the same containment a view's badge gets. */
export const rowsOf = <S, T>(entry: RegisteredSource<S>, read: (source: S) => readonly T[]): readonly T[] => {
    try {
        return read(entry.source);
    } catch (error) {
        console.error(`extension ${entry.owner}: reading its source failed`, error);
        return [];
    }
};
