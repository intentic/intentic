// Reports relative imports from files git holds that resolve only to ignored paths, naming the ignore rule.
// Such imports work locally but fail in clean checkouts; unresolved paths are left to typechecks and tests.
import { ignoredImports, SOURCE } from "./lib/ignored-imports.mjs";

// Ignored on purpose and written before anything imports them, each with what writes it. A path ending in `/` is the
// whole directory a generator owns. Name a file here only with the script that writes it before its first import.
const GENERATED = new Map([
    ["_platform/prisma/generated/", "`prisma generate`, which @intentic/prisma's build and generate scripts run before tsc compiles client.ts"],
]);

// A `dist/` directory is what a build writes and holds no source, so an import reaching into one runs after the build
// that fills it: the package's own post-build scripts (write-schema.mjs, write-lock.mjs) and the extension seed's test
// of its built bundle. The break this check guards is a SOURCE file a pattern swallowed, which cannot live in one.
const BUILD_OUTPUT = /(?:^|\/)dist\//;

const isGenerated = (target) => [...GENERATED.keys()].some((entry) => (entry.endsWith("/") ? target.startsWith(entry) : target === entry));

export const rules = [
    {
        id: "ignored-imports",
        subjects: (path) => SOURCE.test(path),
        allow: false,
        crossFile: true,
        find: (text, path, { tree }) =>
            ignoredImports(path, text, tree)
                .filter(({ target }) => !BUILD_OUTPUT.test(target) && !isGenerated(target))
                .map(({ line, target, rule }) => ({ line, why: `imports ${target}, which .gitignore ignores (${rule}), so it never lands: rename it or add a \`!\` exception` })),
        heading:
            "a file imports a path git ignores, so the import lands without its file and every clean checkout fails to load it: rename the file, or add a `!` exception to the rule; a file a build writes before its first import goes in GENERATED (_tools/checks/ignored-imports.mjs) with the script that writes it",
    },
];
