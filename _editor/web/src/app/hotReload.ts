// Vite can re-evaluate a singleton below an HMR boundary while other modules retain the old instance, splitting state.
// Note each evaluation in the module's own hot data, which Vite keeps across them, and reload on a second one: an edit to
// the singleton itself and an edit to anything it imports both re-run it on the way to the boundary above it.
// Dev only: there is no hot context in production and tests.
//
// THE CALLER WRITES `import.meta.hot` ITSELF (2026-12-15). Vite gives a module a hot context only when its own source
// reads `import.meta.hot`; passing `import.meta` along left `.hot` undefined in every module that called this, so the
// guard did nothing and singletons split under every hot update (the wake listener kept the microphone and its Web Lock
// while its replacement waited on that lock for good, deaf until a reload).
//
// Not known by `import.meta.url` (2026-12-27): where the dev server bundles, every module of a bundle has the bundle's,
// so the second singleton read as the first one run again, and the page reloaded for as long as it was open.

/** Reloads the page when the calling module is evaluated a second time: `reloadOnHotUpdate(import.meta.hot)`. */
export const reloadOnHotUpdate = (hot: ImportMeta[`hot`]): void => {
    if (hot === undefined) {
        return;
    }
    const kept: { evaluated?: true } = hot.data;
    if (kept.evaluated) {
        window.location.reload();
        return;
    }
    kept.evaluated = true;
};
