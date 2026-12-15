// Vite can re-evaluate a singleton below an HMR boundary while other modules retain the old instance, splitting state.
// Track evaluated modules on globalThis (which survives this module's re-evaluation) and reload on a second evaluation:
// an edit to the singleton itself and an edit to anything it imports both re-run it on the way to the boundary above it.
// Dev only: there is no hot context in production and tests.
//
// THE CALLER WRITES `import.meta.hot` ITSELF (2026-12-15). Vite gives a module a hot context only when its own source
// reads `import.meta.hot`; passing `import.meta` along left `.hot` undefined in every module that called this, so the
// guard did nothing and singletons split under every hot update (the wake listener kept the microphone and its Web Lock
// while its replacement waited on that lock for good, deaf until a reload).

declare global {
    // Lives on the window, not this module, since this module is itself re-evaluated by the updates it exists to
    // catch.
    // a `declare global` ambient must use var to reach globalThis
    var intenticSingletonModules: Set<string> | undefined;
}

// Strips Vite's `?t=<stamp>` from a re-executed module's url, so every evaluation of it still names the same
// module.
const moduleId = (url: string): string => url.split(`?`)[0] ?? url;

/** Reloads the page when the calling module is evaluated a second time: `reloadOnHotUpdate(import.meta.url, import.meta.hot)`. */
export const reloadOnHotUpdate = (url: string, hot: ImportMeta[`hot`]): void => {
    if (hot === undefined) {
        return;
    }
    const already = (globalThis.intenticSingletonModules ??= new Set<string>());
    const id = moduleId(url);
    if (already.has(id)) {
        window.location.reload();
        return;
    }
    already.add(id);
};
