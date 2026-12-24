// By address rather than by name: vite.shared.ts is Vite's to load, its own imports end in .ts, and naming it here would
// bring it into the app's typecheck, which refuses those.
type SharedCacheConfig = (name: string, inputs: object, appRoot: string) => { readonly cacheDir: string };
const { sharedCacheConfig }: { sharedCacheConfig: SharedCacheConfig } = await import(new URL(`../vite.shared.ts`, import.meta.url).href);

// Where a dev server's optimizer cache lives (vite.shared.ts, "SHARED OPTIMIZER CACHE"): one directory for every server
// that would write the same thing into it, and never one directory for two that would not.
const inputs = { files: [], optimizeDeps: { include: [`vue`] }, resolve: { conditions: [`@intentic/src`] } };
const cacheDir = (argv: readonly string[] = [], over: Partial<typeof inputs> = {}): string => {
    const before = process.argv;
    process.argv = [...before, ...argv];
    try {
        return sharedCacheConfig(`demo`, { ...inputs, ...over }, `/work/intentic/_site/demo`).cacheDir;
    } finally {
        process.argv = before;
    }
};

it(`is one directory for the same inputs, whatever port a server takes`, () => {
    expect(cacheDir([`--bypass-lock`, `--port`, `47150`])).toBe(cacheDir([`--bypass-lock`, `--port`, `47151`]));
    expect(cacheDir()).not.toBe(cacheDir([], { optimizeDeps: { include: [`vue`, `monaco-editor-core`] } }));
});

// Vite optimizes again over a cache written under other plugin names, and its process lock is a plugin: a server started
// with it by hand rebuilt the cache another conversation's running demo was serving from (2026-12-24).
it(`keeps a server with Vite's process lock off the cache of those without it`, () => {
    expect(cacheDir()).not.toBe(cacheDir([`--bypass-lock`]));
});
