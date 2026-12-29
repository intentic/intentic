// What leaves the repository runs from a production install: the image's trees are `pnpm deploy --prod`
// (prepare-image-trees.sh, its list in payload.mjs), and a published package is `npm install`ed, and neither carries a devDependency. A value
// import of one passes the build, the type check and every suite, all of which run in the development install, and
// fails the first time the shipped program loads it. On 2026-10-06 the daemon imported `ssh2`, declared only as a
// devDependency, and a sandbox rebuilt from that checkout crashed on every boot while its state pre-flight failed on the
// same import. So in every package a shipped unit carries that runs its own compiled output, a value import of a package
// names one of its production dependencies. A bundled package (vite, a build script) inlines what it imports, so it may
// import a devDependency; a type-only import erases.
import { matchesGlob } from "node:path";
import { imagePayload } from "../scripts/image/payload.mjs";
import { publishSet } from "../scripts/lib/packages.mjs";
import { importsOf } from "./lib/imports.mjs";
import { configFor, excludesOf, TEST_FILE } from "./lib/repo.mjs";
import { perTree } from "./lib/tree.mjs";
import { readWorkspaceGraph } from "./lib/workspace-graph.mjs";

const CHECK = "runtime-deps";
const PRODUCTION = ["dependencies", "optionalDependencies", "peerDependencies"];

const manifestOf = (tree, dir) => JSON.parse(tree.read(`${dir}/package.json`));

/* ---- what ships, and how it gets there ------------------------------------------------------------------- */

// Every package a shipped list names, with where it ships. The image's list is the checkout's for both trees: what a
// change starts to ship is judged by what it ships in. A list that names no member, or lost its shape, moved.
const unitsOf = (tree, graph) => {
    const published = publishSet(tree.read);
    if (published === undefined) {
        throw new Error(`${CHECK}: could not read PUB out of _tools/scripts/lib/packages.sh; its shape changed and this rule needs updating`);
    }
    const byDir = new Map(graph.byDir);
    const unlisted = published.filter((dir) => !graph.packages.has(byDir.get(dir)));
    if (unlisted.length > 0) {
        throw new Error(`${CHECK}: PUB names ${unlisted.join(", ")}, which is no workspace member; the list moved and this rule needs updating`);
    }
    const units = new Map([...imagePayload(tree.root).trees.keys()].filter((name) => graph.packages.has(name)).map((name) => [name, new Set(["the sandbox image"])]));
    for (const dir of published) {
        const name = byDir.get(dir);
        units.set(name, new Set([...(units.get(name) ?? []), "npm"]));
    }
    return units;
};

// A shipped package carries its production workspace dependencies into the same install, so they ship with it: package
// name to the unit and the path that carries it.
const carriedBy = (tree, graph) => {
    const shipped = new Map();
    const carry = (name, via) => {
        if (shipped.has(name) || !graph.packages.has(name)) {
            return;
        }
        shipped.set(name, via);
        const manifest = manifestOf(tree, graph.packages.get(name).dir);
        for (const [dependency, spec] of PRODUCTION.flatMap((field) => Object.entries(manifest[field] ?? {}))) {
            if (String(spec).startsWith("workspace:")) {
                carry(dependency, { ...via, path: `${via.path} > ${dependency}` });
            }
        }
    };
    for (const [name, where] of unitsOf(tree, graph)) {
        carry(name, { where: [...where].join(" and "), path: name });
    }
    return shipped;
};

/* ---- the files each one runs, and what they import ------------------------------------------------------- */

// A bundler inlines its imports; only a package that runs what tsc emits (or its source as it is) resolves them where it
// ships. The emitting config is the build's first command's.
const BUNDLED = /\b(?:vite|rolldown|rollup|tsup|webpack|bun build)\b|\bnode\s/;
const runsOwnOutput = (build) => build === undefined || (/^(?:tsgo|tsc)\b/.test(build) && !BUNDLED.test(build));
const TEST_SUPPORT = /(?:^|\/)testing\.ts$|\.testing\.ts$/;
const SOURCE = /^_.*\/src\/.*\.(?:[cm]?[jt]s|vue)$/;
const BUILTIN = /^(?:node|bun|virtual):/;
const packageName = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

// Each shipped package that runs its own output and has devDependencies, by directory: what it may not import, and which
// of its files its build leaves out.
const heldOf = perTree((tree) => {
    const graph = readWorkspaceGraph(tree);
    const held = new Map();
    for (const [name, via] of carriedBy(tree, graph)) {
        const { dir } = graph.packages.get(name);
        const manifest = manifestOf(tree, dir);
        const build = manifest.scripts?.build;
        const production = new Set(PRODUCTION.flatMap((field) => Object.keys(manifest[field] ?? {})));
        const devOnly = new Set(Object.keys(manifest.devDependencies ?? {}).filter((dependency) => !production.has(dependency)));
        if (runsOwnOutput(build) && devOnly.size > 0) {
            const excluded = excludesOf(tree.read(`${dir}/${configFor(build?.split("&&")[0] ?? "")}`) ?? "").map((glob) => glob.replace(/^\.\//, ""));
            held.set(dir, { name, via, devOnly, excluded });
        }
    }
    return held;
});
const dirOf = (path) => path.slice(0, path.indexOf("/src/"));

export const rules = [
    {
        id: CHECK,
        subjects: (path) => SOURCE.test(path) && !path.endsWith(".d.ts") && !TEST_FILE.test(path) && !TEST_SUPPORT.test(path),
        crossFile: true,
        // A manifest is what every file of its package may import, so a change to it brings them all.
        brings: (path, tree) => (path.endsWith("/package.json") ? tree.paths().filter((each) => each.startsWith(path.replace(/package\.json$/, "src/"))) : []),
        find: (text, path, { tree }) => {
            const dir = dirOf(path);
            const held = heldOf(tree).get(dir);
            if (held === undefined || held.excluded.some((glob) => matchesGlob(path.slice(dir.length + 1), glob))) {
                return [];
            }
            const { name, via, devOnly } = held;
            return importsOf(text)
                .filter(({ specifier, typeOnly }) => !typeOnly && !BUILTIN.test(specifier) && devOnly.has(packageName(specifier)))
                .map(({ specifier, line }) => ({ line, why: `${specifier}: ${name} declares ${packageName(specifier)} only as a devDependency, and ${name} ships in ${via.where} (${via.path})` }));
        },
        heading: `A package that ships imports a devDependency, which its production install does not carry: it builds and passes every test here, and fails the moment the shipped program loads it. Move the package to "dependencies", import only its types (\`import type\`), or, if that file never runs where it ships, say why with // allow(${CHECK}): <reason>`,
    },
];
