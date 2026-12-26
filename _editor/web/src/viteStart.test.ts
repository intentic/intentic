import { startFiles, startModules } from "../vite.start";

// What the app needs before it runs, kept in a few files (vite.start.ts): close to 400 of them were asked for one by one.

const MAIN = `/repo/_editor/web/src/main.ts`;
const PRELOAD = `\0vite/preload-helper.js`;
const IMPORTS: Readonly<Record<string, readonly string[]>> = {
    [MAIN]: [`/repo/node_modules/vue/index.js`, `/repo/_editor/web/src/i18n.ts`, PRELOAD],
    "/repo/_editor/web/src/i18n.ts": [`/repo/_editor/web/src/locales/en.json`, `/repo/node_modules/vue/index.js`],
    // Two modules that need each other are both in, once.
    "/repo/node_modules/vue/index.js": [`/repo/node_modules/vue/shared.js`],
    "/repo/node_modules/vue/shared.js": [`/repo/node_modules/vue/index.js`],
};
const importsOf = (id: string): readonly string[] => IMPORTS[id] ?? [];

it(`takes what the entry imports, and what that imports, and nothing a view brings by itself`, () => {
    expect([...startModules(MAIN, importsOf)].toSorted()).toEqual(
        [MAIN, ...Object.keys(IMPORTS).slice(1), `/repo/_editor/web/src/locales/en.json`, PRELOAD].toSorted(),
    );
});

it(`deals each of them to the packages, the words or the app's own, and leaves any other module to its view`, () => {
    const { plugin, output } = startFiles(MAIN);
    const read = {
        getModuleInfo: (id: string) => ({ importedIds: importsOf(id) }),
    };
    (plugin.buildEnd as (this: typeof read) => void).call(read);
    const { groups } = (output as { codeSplitting: { groups: { name: string; priority: number; test: (id: string) => boolean }[] } }).codeSplitting;
    const fileOf = (id: string): string | undefined =>
        groups.toSorted((one, other) => other.priority - one.priority).find(({ test }) => test(id))?.name;
    expect([`/repo/node_modules/vue/shared.js`, `/repo/_editor/web/src/locales/en.json`, MAIN].map(fileOf)).toEqual([
        `start-packages`,
        `start-words`,
        `start`,
    ]);
    expect([`/repo/node_modules/monaco-editor-core/index.js`, `/repo/_editor/web/src/features/settings/SettingsHub.vue`].map(fileOf)).toEqual([
        undefined,
        undefined,
    ]);
    // The build's own helper is in the start and in no file of it: whoever uses one alone would load the rest with it.
    expect(fileOf(PRELOAD)).toBeUndefined();
});

it(`refuses a build that does not hold the entry, rather than dealing nothing`, () => {
    const { plugin } = startFiles(MAIN);
    expect(() => (plugin.buildEnd as (this: unknown) => void).call({ getModuleInfo: () => null })).toThrow(MAIN);
});
