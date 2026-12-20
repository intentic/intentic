// Pins what keeps pnpm's installed copies of the workspace packages in step with their source (injected-copies.mjs):
// which files a copy should hold, that a sync writes, adds and removes exactly those, and leaves the rest alone.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { copiesOf, packedFiles, syncCopy, syncInjected, syncNote } from "./injected-copies.mjs";

const write = (dir, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
};

const sorted = (set) => [...set].sort();

test("a `files` list packs its directories, globs and the files npm always adds, less its negations", () => {
    const dir = mkdtempSync(join(tmpdir(), "packed-"));
    try {
        write(dir, {
            "package.json": "{}",
            "README.md": "",
            "LICENSE": "",
            "bin/run.mjs": "",
            "dist/index.js": "",
            "dist/testing.js": "",
            "src/a.ts": "",
            "src/deep/b.ts": "",
            "src/node.mjs": "",
            "lib/one.ts": "",
            "lib/two.mjs": "",
            "notes.txt": "",
        });
        const pkg = { files: ["dist", "src", "lib/*.ts", "!dist/testing.*"], bin: { run: "./bin/run.mjs" } };
        assert.deepEqual(sorted(packedFiles(dir, pkg)), [
            "LICENSE",
            "README.md",
            "bin/run.mjs",
            "dist/index.js",
            "lib/one.ts",
            "package.json",
            "src/a.ts",
            "src/deep/b.ts",
            "src/node.mjs",
        ]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("without a `files` list everything is packed but node_modules and the build caches", () => {
    const dir = mkdtempSync(join(tmpdir(), "packed-"));
    try {
        write(dir, {
            "package.json": "{}",
            "src/index.ts": "",
            "intentic-extension.json": "{}",
            "node_modules/dep/index.js": "",
            ".cache/tsbuildinfo": "",
            ".turbo/turbo-test.log": "",
            "src/node_modules/nested.js": "",
        });
        assert.deepEqual(sorted(packedFiles(dir, {})), ["intentic-extension.json", "package.json", "src/index.ts"]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a sync rewrites what changed, adds what is new, removes what the source dropped, and touches nothing else", () => {
    const base = mkdtempSync(join(tmpdir(), "copy-sync-"));
    const source = join(base, "source");
    const copy = join(base, "copy");
    try {
        write(source, { "package.json": '{"version":"2"}', "src/index.ts": "export const v = 2;\n", "src/area/new.ts": "export {};\n", "src/same.ts": "same\n" });
        write(copy, {
            "package.json": '{"version":"1"}',
            "src/index.ts": "export const v = 1;\n",
            "src/same.ts": "same\n",
            "src/gone/old.ts": "export {};\n",
            "node_modules/.vite/cache.json": "{}",
            ".cache/tsbuildinfo": "x",
        });
        // A copy is older than the edit that left it behind; a file of the same size and modification time is taken as
        // the same file, so the two sides written within one millisecond here would read as current.
        const anHourAgo = new Date(Date.now() - 3_600_000);
        for (const path of ["package.json", "src/index.ts", "src/same.ts"]) {
            utimesSync(join(copy, path), anHourAgo, anHourAgo);
        }
        const packed = packedFiles(source, {});

        const checked = syncCopy(source, packed, copy, { check: true });
        assert.deepEqual(sorted(checked.written), ["package.json", "src/area/new.ts", "src/index.ts"]);
        assert.deepEqual(checked.removed, ["src/gone/old.ts"]);
        assert.equal(readFileSync(join(copy, "src/index.ts"), "utf8"), "export const v = 1;\n", "a check writes nothing");

        const synced = syncCopy(source, packed, copy);
        assert.deepEqual(sorted(synced.written), sorted(checked.written));
        assert.equal(readFileSync(join(copy, "src/index.ts"), "utf8"), "export const v = 2;\n");
        assert.equal(readFileSync(join(copy, "src/area/new.ts"), "utf8"), "export {};\n");
        assert.equal(existsSync(join(copy, "src/gone")), false, "a directory the removal emptied goes too");
        assert.equal(readFileSync(join(copy, "node_modules/.vite/cache.json"), "utf8"), "{}");
        assert.equal(readFileSync(join(copy, ".cache/tsbuildinfo"), "utf8"), "x");

        assert.deepEqual(syncCopy(source, packed, copy), { written: [], removed: [] }, "a second sync finds nothing to do");
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test("a package's copies are found by its name and folder, peer suffixes included, and no other package's", () => {
    const entry = { name: "_shared/extension-api", pkg: { name: "@intentic/extension-api" } };
    const store = mkdtempSync(join(tmpdir(), "store-"));
    try {
        const folders = [
            "@intentic+extension-api@file+_shared+extension-api_vue@3.5.44_typescript@6.0.3_",
            "@intentic+extension-api@file+_shared+extension-api_vue@3.5.44_typescript@7.0.2_",
            "@intentic+extension-api-extra@file+_shared+extension-api-extra",
            "@intentic+extension-api@file+_shared+extension-apis",
        ];
        for (const folder of folders) {
            write(join(store, folder, "node_modules", folder.startsWith("@intentic+extension-api-extra") ? "@intentic/extension-api-extra" : "@intentic/extension-api"), { "package.json": "{}" });
        }
        assert.deepEqual(
            copiesOf(entry, store).map((copy) => copy.slice(store.length + 1).split("/")[0]),
            folders.slice(0, 2),
        );
    } finally {
        rmSync(store, { recursive: true, force: true });
    }
});

test("asked for one package, it syncs the copies of what that package reads and says what it did", () => {
    const base = mkdtempSync(join(tmpdir(), "closure-"));
    const store = join(base, "node_modules/.pnpm");
    const entry = (dir, name, dependencies = {}) => ({ name: dir, dir: join(base, dir), pkg: { name, dependencies } });
    const all = [
        entry("_shared/api", "@x/api"),
        entry("_shared/other", "@x/other"),
        entry("_editor/web", "@x/web", { "@x/api": "workspace:*" }),
    ];
    try {
        for (const { name, dir, pkg } of all) {
            write(dir, { "package.json": "{}", "src/index.ts": `export const name = "${pkg.name}";\n` });
            write(join(store, `${pkg.name.replace("/", "+")}@file+${name.replace("/", "+")}`, "node_modules", pkg.name), { "package.json": "{}", "src/index.ts": "old\n" });
        }
        const result = syncInjected({ forPackage: "@x/web", all, storeDir: store });
        assert.deepEqual(
            result.changed.map(({ name, written }) => [name, written]),
            [["@x/api", ["src/index.ts"]], ["@x/web", ["src/index.ts"]]],
        );
        assert.equal(result.looked, 2);
        assert.equal(syncNote(result), "installed copies: 2 of 2 refreshed from source (@x/api, @x/web; 2 files)");
        assert.equal(readFileSync(join(store, "@x+other@file+_shared+other/node_modules/@x/other/src/index.ts"), "utf8"), "old\n");
        assert.equal(syncNote(syncInjected({ forPackage: "@x/web", all, storeDir: store })), "installed copies: 2 current");
        assert.deepEqual(syncInjected({ forPackage: "@x/nothing", all, storeDir: store }), { looked: 0, changed: [] });
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});
