import type { Component } from "vue";
import { type ViewChunk, viewChunk } from "../../components/chunk/viewChunk";
import type { RegisteredAskSource } from "./askSources";

// The code of a source's `card`, fetched the first time one is opened and kept for the tab's life. By registration, so an
// extension loaded again draws its new code.
const chunks = new WeakMap<RegisteredAskSource, ViewChunk<Component>>();

export const cardChunk = (entry: RegisteredAskSource): ViewChunk<Component> | undefined => {
    const { card } = entry.source;
    if (card === undefined) {
        return undefined;
    }
    const chunk = chunks.get(entry) ?? viewChunk(card);
    chunks.set(entry, chunk);
    return chunk;
};
