// Pins that knip's cache answers for a checkout it was not written in, by what the files hold and not when they were
// written, and only where the answer still stands (knip-cache.mjs, knip-preload.mjs).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { deserialize, serialize } from "node:v8";
import { contentStamps } from "./content-stamps.mjs";
import { knipCacheOf, useKnipCache } from "./knip-cache.mjs";
import { root as repository } from "./repo.mjs";

const KNIP = join(repository, "node_modules/knip/bin/knip.js");
const PRELOAD = pathToFileURL(join(import.meta.dirname, "knip-preload.mjs")).href;

const scratch = (t) => {
    const at = realpathSync(mkdtempSync(join(tmpdir(), "knip-cache-")));
    t.after(() => rmSync(at, { recursive: true, force: true }));
    return at;
};
const written = (root, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
};
// The tree at `root` made again as a new checkout of `files` is: the same path, every file newly written.
const checkout = (root, files) => {
    rmSync(root, { recursive: true, force: true });
    written(root, files);
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
};
const findings = (root, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [...args.slice(0, -1), KNIP, "--reporter", "json", "--no-progress", "--no-exit-code", ...args.at(-1)], { cwd: root, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout)
        .issues.flatMap(({ file, ...kinds }) => Object.entries(kinds).flatMap(([kind, items]) => items.map(({ name }) => `${kind} ${file} ${name}`)))
        .toSorted();
};

test("a new checkout reads the entries an earlier one wrote, and what its own files say differently", { skip: !existsSync(KNIP) }, (t) => {
    const at = scratch(t);
    const root = join(at, "tree");
    const cache = join(at, "cache");
    const cached = () => findings(root, "--import", PRELOAD, ["--cache", "--cache-location", cache]);
    const uncached = () => findings(root, []);
    const files = {
        "package.json": `{ "name": "tree", "type": "module", "main": "src/index.ts" }`,
        "knip.json": `{ "entry": ["src/index.ts"], "project": ["src/**/*.ts"] }`,
        "src/index.ts": `import { used } from "./lib/a.ts";\nconsole.log(used);\n`,
        "src/lib/a.ts": `export const used = 1;\nexport const spare = 2;\n`,
    };
    checkout(root, files);
    assert.deepEqual(cached(), ["exports src/lib/a.ts spare"]);

    // An entry only the cache holds, so a run that names it read the entry rather than the file.
    const entries = join(cache, readdirSync(cache).find((name) => name.startsWith("root-")));
    const kept = deserialize(readFileSync(entries));
    const [, analyses] = kept;
    const { exports } = analyses.get(join(root, "src/lib/a.ts")).data;
    exports.set("ghost", { ...exports.get("spare"), identifier: "ghost" });
    writeFileSync(entries, serialize(kept));
    checkout(root, files);
    assert.deepEqual(cached(), ["exports src/lib/a.ts ghost", "exports src/lib/a.ts spare"]);

    // A file more leaves the others' entries as they are.
    checkout(root, { ...files, "src/lib/new.ts": `export const fresh = 1;\n` });
    assert.deepEqual(cached(), ["exports src/lib/a.ts ghost", "exports src/lib/a.ts spare", "files src/lib/new.ts src/lib/new.ts"]);
    checkout(root, files);

    // Its text changed, by an edit git has not been told of: read again.
    written(root, { "src/lib/a.ts": `export const used = 1;\nexport const other = 2;\n` });
    assert.deepEqual(cached(), uncached());

    // The file an unchanged importer imports is gone, and a file nothing imports is new.
    const { "src/lib/a.ts": a, ...rest } = files;
    checkout(root, { ...rest, "src/lib/b.ts": a });
    assert.deepEqual(cached(), uncached());
    assert.ok(cached().includes("files src/lib/b.ts src/lib/b.ts"));
    // And there again.
    checkout(root, { ...files, "src/lib/a.ts": `${a}export const third = 3;\n` });
    assert.deepEqual(cached(), uncached());
});

test("a path's stamp is what it holds: the same however it came to hold it, another for another text or listing", (t) => {
    const root = join(scratch(t), "tree");
    const files = { "a.ts": "one\n", "deep/b.ts": "two\n" };
    const stamped = () => {
        const { file, directory } = contentStamps(root);
        return [file(join(root, "a.ts")), file(join(root, "deep/b.ts")), directory(root), directory(join(root, "deep"))];
    };
    checkout(root, files);
    const tracked = stamped();
    assert.ok(tracked.every((stamp) => Number.isSafeInteger(stamp) && new Date(stamp).getTime() === stamp));
    // Not added yet: hashed here rather than read from git's index.
    execFileSync("git", ["rm", "-q", "-r", "--cached", "."], { cwd: root });
    assert.deepEqual(stamped(), tracked);
    checkout(root, files);
    written(root, { "a.ts": "won\n", "deep/c.ts": "three\n" });
    const [a, b, top, deep] = stamped();
    assert.notEqual(a, tracked[0]);
    assert.deepEqual([b, top], [tracked[1], tracked[2]]);
    assert.notEqual(deep, tracked[3]);
    // A link holds what it leads to, whatever blob git keeps for the link itself.
    symlinkSync("deep/b.ts", join(root, "link.ts"));
    execFileSync("git", ["add", "link.ts"], { cwd: root });
    assert.equal(contentStamps(root).file(join(root, "link.ts")), tracked[1]);
});

test("the cache's folder is one per tree path and set of deciding files, and only the last used are kept", (t) => {
    const at = scratch(t);
    const [checkoutAt, snapshot] = [join(at, "checkout"), join(at, "snapshot")];
    const deciding = { "package.json": "{}", "knip.json": "{}" };
    written(checkoutAt, deciding);
    written(snapshot, deciding);
    const folder = (root) => knipCacheOf(root, Object.keys(deciding), at);
    const before = folder(checkoutAt);
    assert.equal(folder(checkoutAt), before);
    assert.notEqual(folder(snapshot), before, "a base snapshot's answers are never a checkout's");
    written(checkoutAt, { "package.json": `{ "exports": "./a.ts" }` });
    assert.notEqual(folder(checkoutAt), before);

    const folders = Array.from({ length: 20 }, (_, day) => join(at, "folders", String(day)));
    folders.forEach((each, day) => useKnipCache(each, new Date(Date.UTC(2026, 0, day + 1))));
    useKnipCache(folders[8], new Date(Date.UTC(2026, 1, 1)));
    useKnipCache(folders[0], new Date(Date.UTC(2026, 1, 2)));
    assert.deepEqual(folders.filter((each) => existsSync(each)), [folders[0], ...folders.slice(8, 20).filter((each) => each !== folders[9])]);
});
