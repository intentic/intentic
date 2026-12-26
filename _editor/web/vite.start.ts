import type { BuildOptions, Plugin } from "vite";

// THE START IN A FEW FILES (2026-12-26). What main.ts imports before it can run is some 1,700 modules, and left to itself
// the bundler cuts them into one file for every set of views that shares them: close to 400, most of them a few hundred
// bytes, each asked for, answered by the service worker and linked by itself before the first line ran. Kept in three
// files they are the same code, and the same work, in three requests: the app's page is on screen 0.13 s sooner of 0.81 s
// on a Galaxy S25, and a tenth sooner on a slowed processor.
//
// Three and not one, by what changes them: the packages stand still between most releases, so a browser that has them keeps
// them. Nothing else is lost: a release already changed about half of the 400, since a file's name is written into
// every file that imports it.
//
// What only a view needs stays out, in that view's own files, as before.

const KINDS: readonly { readonly name: string; readonly holds: (id: string) => boolean }[] = [
    { name: `start-packages`, holds: (id) => id.includes(`/node_modules/`) },
    { name: `start-words`, holds: (id) => id.includes(`/locales/`) },
    { name: `start`, holds: () => true },
];

/** Every module `root` needs before it runs, itself among them: its static imports and theirs. Pure. */
export const startModules = (root: string, importsOf: (id: string) => readonly string[]): ReadonlySet<string> => {
    const found = new Set<string>();
    const ahead = [root];
    for (let id = ahead.pop(); id !== undefined; id = ahead.pop()) {
        if (!found.has(id)) {
            found.add(id);
            ahead.push(...importsOf(id));
        }
    }
    return found;
};

/** The build's half (`plugin`) and its output's (`output`) for the app whose entry is `main`, a module's full path. */
export const startFiles = (main: string): { readonly plugin: Plugin; readonly output: NonNullable<BuildOptions["rolldownOptions"]>["output"] } => {
    let start: ReadonlySet<string> = new Set();
    return {
        plugin: {
            name: `intentic-start-files`,
            apply: `build`,
            // Known once every module is read, and asked for after that, as the bundler deals them into files.
            buildEnd(error) {
                if (error !== undefined) {
                    return;
                }
                if (this.getModuleInfo(main) === null) {
                    throw new Error(`the start's own files: no module ${main} in this build`);
                }
                start = startModules(main, (id) => this.getModuleInfo(id)?.importedIds ?? []);
            },
        },
        output: {
            codeSplitting: {
                includeDependenciesRecursively: false,
                // The bundler's and the build's own helpers (`\0…`) stay out: a page may use one before the app is its to start,
                // as the demo's entry does, and would load the whole start with it.
                groups: KINDS.map(({ name, holds }, at) => ({
                    name,
                    priority: KINDS.length - at,
                    test: (id: string) => start.has(id) && !id.startsWith(`\0`) && holds(id),
                })),
            },
            // A module runs when the first one that needs it does, whichever file it is in: files that import each other would
            // otherwise run in the order they arrived, and one module would read another before it had run.
            strictExecutionOrder: true,
        },
    };
};
