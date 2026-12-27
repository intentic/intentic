// Folders an app rebuilds by itself: Chromium's and Electron's caches, crash dumps, metrics and downloaded models.
const CACHE_DIRS: ReadonlySet<string> = new Set([
    "Cache",
    "Code Cache",
    "GPUCache",
    "GrShaderCache",
    "GraphiteDawnCache",
    "ShaderCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GPUPersistentCache",
    "CacheStorage",
    "ScriptCache",
    "component_crx_cache",
    "extensions_crx_cache",
    "Crashpad",
    "Crash Reports",
    "BrowserMetrics",
    "optimization_guide_model_store",
    "OnDeviceHeadSuggestModel",
    "Safe Browsing",
    "screen_ai",
]);

// Files with no state in them: Chromium's single-instance locks (a restored one would name a dead process) and its
// spare metrics file.
const SKIPPED_FILE = /^(Singleton(Lock|Socket|Cookie)|BrowserMetrics-spare\.pma)$/u;

// Whether a name is left out wherever it appears below a root.
export const skippedAnywhere = (name: string, isDir: boolean): boolean => (isDir ? CACHE_DIRS.has(name) : SKIPPED_FILE.test(name));
