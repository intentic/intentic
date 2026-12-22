// Bundles the daemon's main thread into one file, for the image: node bundle-daemon.mjs <deployed sandbox dir>. Run by
// prepare-image-trees.sh on the deployed tree, never by a build: a checkout's dist stays as tsc wrote it, so a dev
// sandbox that mounts its own dist runs unbundled exactly as before.
//
// Why: an idle daemon loaded 3,268 modules, and each kept its source, its module record and the ESM loader's caches. One
// file instead cost 31 MB less heap and 27 MB less resident memory on a copy of a real workspace (2026-11-29, five
// minutes after boot: 120 against 152 MB of heap, 288 against 315 MB RSS). Not minified: the saving is in the module
// count, and minifying bought 7 MB more at the cost of every logged stack trace.
//
// The bundle replaces dist/main.js itself: hosts, the process scan and port identity know the daemon by that path. Every
// other file of dist/ and node_modules/ stays, because workers and child processes start from their own files
// (siblingModule, backend-host-main.js), and each bundled module's import.meta and __dirname are rewritten to the file it
// came from, so whatever it finds relative to itself (a worker, image-packs/, package.json) is where it was.
import { readFile, writeFile } from "node:fs/promises";
import { findPackageJSON, isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

// Loaded from node_modules at run time, never inlined: native addons, packages that find files beside themselves or
// spawn workers from their own paths, SDKs the engine store swaps for its own copy (or that the image does not carry),
// and packages that import a dependency by a computed name, which only resolves from their own directory. Each must be
// a direct dependency of @intentic/sandbox, so it resolves from dist/ (checked below).
const EXTERNAL = new Set([
    "@agentclientprotocol/sdk",
    "@anthropic-ai/claude-agent-sdk",
    "@cursor/sdk",
    "@huggingface/hub",
    "@huggingface/transformers",
    "@muse-code/sdk",
    "@parcel/watcher",
    "@xterm/headless",
    "chokidar",
    "file-type",
    "mysql2",
    "pg",
    "pino",
    "playwright",
    "quickjs-emscripten-core",
    "sharp",
    "ssh2",
    "web-push",
    "ws",
]);

// Bundled modules that load something by a computed name, each read and found safe: an absolute file URL, a name that
// resolves the same from dist/, or a require made from the module's own import.meta.url (which the rewrite keeps
// pointing at its own file). Any other such module fails the bundle, since the name it computes would resolve from dist/
// instead of from where the module was.
const REVIEWED_DYNAMIC = [/\/dist\/engines\//, /\/dist\/runtimes\/cursor\//, /\/@puristic\/env\//, /\/@intentic\/speech\/dist\/transcribe\.js$/];
const DYNAMIC_LOAD = /\bimport\(\s*[^"'`\s)]|\brequire\(\s*[^"'`\s)]|\brequire\.resolve\(/;

// Externals the image deliberately does not carry (prepare-image-trees.sh prunes @cursor/sdk, whose licence does not
// allow redistribution); the daemon imports the copy the engine store installed instead.
const ABSENT_FROM_IMAGE = new Set(["@cursor/sdk"]);

// Whether a package resolves from `file`, as node would look for it from there. findPackageJSON says "not found" by
// throwing ERR_MODULE_NOT_FOUND; anything else it throws is a real failure and stops the bundle.
const resolvesFrom = (name, file) => {
    try {
        return findPackageJSON(name, pathToFileURL(file)) !== undefined;
    } catch (error) {
        if (error?.code === "ERR_MODULE_NOT_FOUND") {
            return false;
        }
        throw error;
    }
};

const packageOf = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

// The banner's names for the bundle's own location; each rewritten module reads its file and folder through these.
const BANNER = [
    `import { createRequire as __bundleRequire } from "node:module";`,
    `import { dirname as __bundleDirname, join as __bundleJoin } from "node:path";`,
    `import { fileURLToPath as __bundleToPath, pathToFileURL as __bundleToUrl } from "node:url";`,
    `const require = __bundleRequire(import.meta.url);`,
    `const __bundleDir = __bundleDirname(__bundleToPath(import.meta.url));`,
    `const __bundleAt = (rel) => __bundleJoin(__bundleDir, rel);`,
].join("\n");

const esmOrCjs = new Map();
// Whether a .js file is CommonJS, by its nearest package.json, the way Node decides it.
const isCommonJs = async (file) => {
    if (file.endsWith(".cjs")) {
        return true;
    }
    if (file.endsWith(".mjs")) {
        return false;
    }
    const manifest = findPackageJSON(pathToFileURL(file));
    if (manifest === undefined) {
        return true;
    }
    if (!esmOrCjs.has(manifest)) {
        esmOrCjs.set(manifest, JSON.parse(await readFile(manifest, "utf8")).type !== "module");
    }
    return esmOrCjs.get(manifest);
};

// The file the daemon is started from, relative to dist/: the one module of the bundle that is the program.
const ENTRY = "main.js";

// One module's source with every name for its own location pointing at the file it was read from, relative to dist/.
// `import.meta.main` stays only in the entry: a bundle is one module to Node, so in every other one it would be true too,
// and a module that is also a command would run it in place of the daemon (2026-12-22: memory-room.mjs did, and each
// image's daemon exited 0 as it started).
export const relocated = (source, { rel, commonJs }) => {
    const file = JSON.stringify(rel.split(sep).join("/"));
    const folder = JSON.stringify(dirname(rel).split(sep).join("/"));
    const url = `__bundleToUrl(__bundleAt(${file})).href`;
    let out = (rel === ENTRY ? source : source.replace(/\bimport\.meta\.main\b/g, "false"))
        .replaceAll("import.meta.url", url)
        .replaceAll("import.meta.filename", `__bundleAt(${file})`)
        .replaceAll("import.meta.dirname", `__bundleAt(${folder})`)
        .replace(/import\.meta(?![.\w])/g, `({ url: ${url}, filename: __bundleAt(${file}), dirname: __bundleAt(${folder}), resolve: (s) => import.meta.resolve(s) })`);
    if (commonJs) {
        out = out.replace(/(?<![.\w$])__dirname\b/g, `__bundleAt(${folder})`).replace(/(?<![.\w$])__filename\b/g, `__bundleAt(${file})`);
    }
    return out;
};

// V8 holds a script's source in one byte per character only when every character fits; a few left in regular expressions
// doubled the whole bundle's 14 MB. An escape means the same character in a string, a template, a regex or a name.
export const asciiOnly = (source) => source.replace(/[^\x00-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

const main = async () => {
    const [given] = process.argv.slice(2);
    if (given === undefined) {
        throw new Error("usage: node bundle-daemon.mjs <deployed sandbox dir>");
    }
    // esbuild takes absWorkingDir only absolute, and prepare-image-trees.sh passes ".image-out/sandbox".
    const root = resolve(given);
    // Loaded here, not at the top: the tests of the helpers above run where no node_modules is installed.
    const { build } = await import("esbuild");
    const dist = join(root, "dist");
    const entry = join(dist, ENTRY);
    const unreviewed = [];
    const result = await build({
        entryPoints: [entry],
        // Paths esbuild writes into the bundle's comments read from the deployed tree, wherever the script runs.
        absWorkingDir: root,
        bundle: true,
        write: false,
        outfile: entry,
        platform: "node",
        format: "esm",
        target: "node24",
        keepNames: true,
        metafile: true,
        logLevel: "warning",
        // The deployed tree's tsconfig extends one the deploy does not carry; nothing here needs it.
        tsconfigRaw: "{}",
        banner: { js: BANNER },
        plugins: [
            {
                name: "daemon-bundle",
                setup(bundler) {
                    bundler.onResolve({ filter: /^[^./]/ }, (args) =>
                        args.path.startsWith("node:") || EXTERNAL.has(packageOf(args.path)) ? { path: args.path, external: true } : undefined,
                    );
                    bundler.onLoad({ filter: /\.(m?js|cjs)$/ }, async (args) => {
                        const source = await readFile(args.path, "utf8");
                        if (DYNAMIC_LOAD.test(source) && !REVIEWED_DYNAMIC.some((pattern) => pattern.test(args.path))) {
                            unreviewed.push(args.path);
                        }
                        const commonJs = await isCommonJs(args.path);
                        return { contents: relocated(source, { rel: relative(dist, args.path), commonJs }), loader: "js", resolveDir: dirname(args.path) };
                    });
                },
            },
        ],
    });
    if (unreviewed.length > 0) {
        throw new Error(`these modules load something by a computed name, which would resolve from dist/ once bundled; make their package external or review them:\n  ${unreviewed.join("\n  ")}`);
    }
    const externals = new Set(Object.values(result.metafile.outputs).flatMap((output) => output.imports.filter((one) => one.external && !isBuiltin(one.path)).map((one) => packageOf(one.path))));
    const unresolved = [...externals].filter((name) => !ABSENT_FROM_IMAGE.has(name) && !resolvesFrom(name, entry));
    if (unresolved.length > 0) {
        throw new Error(`external packages that do not resolve from ${dist}: ${unresolved.join(", ")}`);
    }
    const [output] = result.outputFiles;
    await writeFile(entry, asciiOnly(output.text));
    console.log(`bundled ${Object.keys(result.metafile.inputs).length} modules into ${entry} (${(output.contents.length / 2 ** 20).toFixed(1)} MiB)`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
