import type { ViewRegistration } from "@intentic/extension-api";
import type { Component } from "vue";
import { type ViewChunk, viewChunk } from "../components/chunk/viewChunk";

// One chunk per registration, made when it is first asked for and kept by registration identity: a view never refetches
// when a host recomputes, and runtime-registered extensions join the same cache (entries die with their registration when
// it is disposed). Apart from ExtensionView.vue, so what warms a section before it is opened (shell/prefetch/) fetches the
// very chunk that view then draws.
const chunks = new WeakMap<ViewRegistration, ViewChunk<Component>>();

export const extensionChunk = (registration: ViewRegistration): ViewChunk<Component> => {
    const known = chunks.get(registration);
    if (known !== undefined) {
        return known;
    }
    const chunk = viewChunk(registration.view);
    chunks.set(registration, chunk);
    return chunk;
};
