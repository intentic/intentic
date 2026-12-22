// What the daemon's bundle keeps of each module (bundle-daemon.mjs): every name a module has for its own location still
// names the file it came from, and the source V8 holds stays one byte per character without changing what it means.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runInThisContext } from "node:vm";
import { asciiOnly, relocated } from "./bundle-daemon.mjs";

const DIST = "/opt/sandbox/dist";

// Evaluates a relocated expression with the banner's two names, as the bundle at DIST/main.js would.
const evaluated = (expression) => runInThisContext(`(__bundleAt, __bundleToUrl) => ${expression}`)((rel) => join(DIST, rel), pathToFileURL);

test("a bundled module's import.meta names the file it came from, in dist/ or in node_modules/", () => {
    const own = "[import.meta.url, import.meta.dirname, import.meta.filename]";
    assert.deepEqual(evaluated(relocated(own, { rel: "workspace/watch/workspace-watch.js", commonJs: false })), [
        "file:///opt/sandbox/dist/workspace/watch/workspace-watch.js",
        "/opt/sandbox/dist/workspace/watch",
        "/opt/sandbox/dist/workspace/watch/workspace-watch.js",
    ]);
    assert.deepEqual(evaluated(relocated("import.meta.url", { rel: "../node_modules/.pnpm/x@1/node_modules/x/index.js", commonJs: false })), "file:///opt/sandbox/node_modules/.pnpm/x@1/node_modules/x/index.js");
});

test("import.meta handed on whole (siblingModule) carries the module's own url and filename", () => {
    const out = relocated("siblingModule(import.meta, 'search-index-worker')", { rel: "sessions/search/search-index.js", commonJs: false });
    assert.match(out, /^siblingModule\(\(\{ url: __bundleToUrl\(__bundleAt\("sessions\/search\/search-index\.js"\)\)\.href, filename: __bundleAt\("sessions\/search\/search-index\.js"\)/);
});

// (2026-12-22) A bundle is one module to Node, so `import.meta.main` was true in all of them: memory-room.mjs, which is a
// command too, ran its command and exited 0 in place of the daemon.
test("only the entry is the program: a bundled module that is also a command does not run it", () => {
    const guard = "if (import.meta.main) { run(); }";
    assert.equal(relocated(guard, { rel: "../node_modules/@intentic/constants/src/memory-room.mjs", commonJs: false }), "if (false) { run(); }");
    assert.equal(relocated(guard, { rel: "main.js", commonJs: false }), guard);
});

test("__dirname is the module's folder in CommonJS, and left alone in an ES module that declares its own", () => {
    const commonJs = relocated("[__dirname, __filename, options.__dirname]", { rel: "../node_modules/y/lib/index.js", commonJs: true });
    assert.equal(commonJs, '[__bundleAt("../node_modules/y/lib"), __bundleAt("../node_modules/y/lib/index.js"), options.__dirname]');
    const esm = "const __dirname = dirname(fileURLToPath(import.meta.url));";
    assert.match(relocated(esm, { rel: "a.js", commonJs: false }), /^const __dirname = /);
});

test("escaping non-ASCII keeps strings, regular expressions and astral characters meaning the same", () => {
    const source = "[/['‘’]/g.test('’'), '— café', '\u{1F600}'.length]";
    const escaped = asciiOnly(source);
    assert.match(escaped, /^[\x00-\x7e]*$/);
    assert.deepEqual(runInThisContext(escaped), [true, "— café", 2]);
});
