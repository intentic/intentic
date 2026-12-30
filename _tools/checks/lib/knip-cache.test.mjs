// Pins that knip's cache answers for a checkout it was not written in, by what the files hold and not when they were
// written, and only where the answer still stands (knip-cache.mjs, knip-preload.mjs).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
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
const listed = (report) =>
    JSON.parse(report)
        .issues.flatMap(({ file, ...kinds }) => Object.entries(kinds).flatMap(([kind, items]) => items.map(({ name }) => `${kind} ${file} ${name}`)))
        .toSorted();
const findingsOf = (knip, root, ...args) => {
    const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [...args.slice(0, -1), knip, "--reporter", "json", "--no-progress", "--no-exit-code", ...args.at(-1)],
        { cwd: root, encoding: "utf8" },
    );
    assert.equal(status, 0, stderr);
    return listed(stdout);
};
const findings = (root, ...args) => findingsOf(KNIP, root, ...args);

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
    const entries = join(
        cache,
        readdirSync(cache).find((name) => name.startsWith("root-")),
    );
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

test("what a published package's built types import is parsed once, and again when their text changes", { skip: !existsSync(KNIP) }, (t) => {
    const at = scratch(t);
    const root = join(at, "tree");
    const cache = join(at, "cache");
    const cached = () => findings(root, "--import", PRELOAD, ["--cache", "--cache-location", cache]);
    const uncached = () => findings(root, []);
    checkout(root, {
        "package.json": `{ "name": "tree", "type": "module", "main": "dist/index.js", "types": "dist/index.d.ts" }`,
        "knip.json": `{ "entry": ["src/index.ts"], "project": ["src/**/*.ts"] }`,
        "src/index.ts": `export const one = 1;\n`,
        "dist/index.d.ts": `export * from "./deep.js";\n`,
        "dist/deep.d.ts": `import type { Shape } from "undeclared-one";\nexport declare const one: Shape;\n`,
    });
    const said = cached();
    assert.deepEqual(said, uncached());
    assert.ok(
        said.some((line) => line.endsWith("dist/deep.d.ts undeclared-one")),
        said.join(", "),
    );

    // A name only the kept answer holds, so a run that says it read the answer rather than the file.
    const answers = join(
        cache,
        readdirSync(cache).find((name) => name.startsWith("published-")),
    );
    writeFileSync(answers, readFileSync(answers, "utf8").replaceAll("undeclared-one", "undeclared-ghost"));
    assert.ok(cached().some((line) => line.endsWith("undeclared-ghost")));

    written(root, { "dist/deep.d.ts": `import type { Shape } from "undeclared-two";\nexport declare const one: Shape;\n` });
    assert.deepEqual(cached(), uncached());
    writeFileSync(answers, "{ not an answer");
    assert.deepEqual(cached(), uncached());
});

// A workspace whose config names a package, and that package's own names: what a base snapshot leads knip through.
const LENT = {
    "package.json": `{ "name": "tree", "private": true, "type": "module", "workspaces": ["packages/*"], "devDependencies": { "@t/tool": "*" } }`,
    "knip.json": `{ "workspaces": { ".": { "entry": ["build.config.mjs"], "project": ["*.mjs"] }, "packages/*": { "entry": ["src/index.ts"], "project": ["**/*.ts"] } } }`,
    "build.config.mjs": `import { tool } from "@t/tool";\nexport default tool;\n`,
    "packages/tool/package.json": `{ "name": "@t/tool", "private": true, "type": "module", "exports": "./src/index.ts", "dependencies": { "@t/kit": "*", "dep": "1" } }`,
    "packages/kit/package.json": `{ "name": "@t/kit", "private": true, "type": "module", "exports": { ".": "./src/index.ts", "./*": "./*" } }`,
    "packages/kit/src/index.ts": `export const kit = 1;\n`,
    "packages/kit/extra.ts": `export const extra = 1;\n`,
};
// Only the package the config names uses `dep` and the kit's second module, or nothing does.
const USING = {
    "packages/tool/src/index.ts": `import { dep } from "dep";\nimport { extra } from "@t/kit/extra.ts";\nexport const tool = [dep, extra];\n`,
};
const UNUSING = { "packages/tool/src/index.ts": `export const tool = [];\n` };
const UNUSED = [
    "dependencies packages/tool/package.json @t/kit",
    "dependencies packages/tool/package.json dep",
    "files packages/kit/extra.ts packages/kit/extra.ts",
];
const installed = (root) => {
    written(root, {
        "node_modules/dep/package.json": `{ "name": "dep", "version": "1.0.0", "main": "index.js" }`,
        "node_modules/dep/index.js": `exports.dep = 1;\n`,
        // Built, as a checkout is and a base snapshot never.
        "packages/tool/dist/deep.js": `export const deep = 1;\n`,
    });
    mkdirSync(join(root, "node_modules/@t"));
    for (const name of ["tool", "kit"]) {
        symlinkSync(join("../../packages", name), join(root, "node_modules/@t", name));
    }
};
// `base` as a snapshot whose install is lent by the checkout beside it, which holds `asking`.
const lentBy = (at, base, asking) => {
    const [lender, snapshot] = ["lender", "snapshot"].map((name) => join(at, name));
    checkout(lender, asking);
    installed(lender);
    checkout(snapshot, base);
    symlinkSync(join(lender, "node_modules"), join(snapshot, "node_modules"));
    return snapshot;
};

// 2026-12-30: a base snapshot's knip walked 5,900 files of the checkout that lent it an install, every run, and a name only
// those files use hid what stood unused at the base.
test("a tree whose install is lent answers as with one of its own, whatever the lender's files name", { skip: !existsSync(KNIP) }, (t) => {
    const at = scratch(t);
    // The config names a built file, which its source answers for.
    const naming = {
        "build.config.mjs": `import { deep } from "@t/tool/dist/deep.js";\nexport default deep;\n`,
        "packages/tool/package.json": `{ "name": "@t/tool", "private": true, "type": "module", "main": "dist/index.js", "dependencies": { "@t/kit": "*", "dep": "1" } }`,
        "packages/tool/tsconfig.json": `{ "compilerOptions": { "outDir": "dist", "rootDir": "src" } }`,
        "packages/tool/src/index.ts": `export const tool = 1;\n`,
        "packages/tool/src/deep.ts": `import { dep } from "dep";\nimport { extra } from "@t/kit/extra.ts";\nexport const deep = [dep, extra];\n`,
    };
    for (const [base, asking, expected] of [
        [USING, USING, []],
        [USING, UNUSING, []],
        [UNUSING, USING, UNUSED],
        [UNUSING, UNUSING, UNUSED],
        [naming, naming, []],
    ]) {
        const own = join(at, "own");
        checkout(own, { ...LENT, ...base });
        installed(own);
        assert.deepEqual(findings(own, []), expected);
        const snapshot = lentBy(at, { ...LENT, ...base }, { ...LENT, ...asking });
        assert.deepEqual(findings(snapshot, "--import", PRELOAD, ["--cache", "--cache-location", join(at, "cache")]), expected);
    }
});

// What the kit publishes names a package nobody declared, so each shortcut has something here to answer for.
const PUBLISHING = {
    ...LENT,
    "pnpm-workspace.yaml": `packages: ["packages/*"]\n`,
    "packages/kit/package.json": `{ "name": "@t/kit", "type": "module", "types": "dist/index.d.ts", "exports": { ".": "./src/index.ts", "./*": "./*" } }`,
    "packages/kit/dist/index.d.ts": `import type { Shape } from "undeclared-one";\nexport declare const kit: Shape;\n`,
};
const RESOLVER = "util/resolve.js";
const PUBLISHED = "typescript/get-published-type-dependencies.js";
// knip over `root` with `cache`, and which modules' shortcuts the preload says are off, one line each.
const preloaded = (root, cache) => {
    const at = join(root, "node_modules/knip/bin/knip.js");
    const args = ["--reporter", "json", "--no-progress", "--no-exit-code", "--cache", "--cache-location", cache];
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", PRELOAD, at, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    const off = stderr.split("\n").filter((line) => line !== "");
    assert.deepEqual(
        off.filter((line) => !/^knip-preload: the shortcut over knip's \S+ is off, so this scan is slower: ./u.test(line)),
        [],
    );
    return { said: listed(stdout), off: off.map((line) => line.split(" ")[5]), stderr };
};
const lendKnip = (snapshot, place) => {
    const shipped = realpathSync(join(repository, "node_modules/knip"));
    for (const name of readdirSync(dirname(shipped)).filter((each) => each !== "knip")) {
        symlinkSync(join(dirname(shipped), name), join(snapshot, "node_modules", name));
    }
    place(shipped, join(snapshot, "node_modules/knip"));
};

test("the installed knip is the one both shortcuts were read over", { skip: !existsSync(KNIP) }, (t) => {
    const at = scratch(t);
    const snapshot = lentBy(at, { ...PUBLISHING, ...UNUSING }, { ...PUBLISHING, ...UNUSING });
    lendKnip(snapshot, symlinkSync);
    const { off, stderr } = preloaded(snapshot, join(at, "cache"));
    assert.deepEqual(off, [], `the dead-code check is slower until lib/knip-preload.mjs is read again over this knip:\n${stderr}`);
});

// A hook on what knip no longer calls says nothing, and what throws while a published type is parsed knip skips: either
// would lose findings in silence, so over a knip that moved what a shortcut rests on, the scan is knip's own.
for (const [moved, to, off] of [
    ["_getImportsAndExports", "_moved", [PUBLISHED]],
    ["get-published-type-dependencies", "moved", [PUBLISHED]],
    ["_resolveModuleSync", "_moved", [RESOLVER]],
    ["/resolve.js", "/moved.js", [RESOLVER, PUBLISHED]],
]) {
    test(`a knip that moved ${moved} is scanned without the shortcut over it, to the same findings`, { skip: !existsSync(KNIP) }, (t) => {
        const at = scratch(t);
        // The two resolvers answer apart where only the lender uses what the base holds. As many files as a run writes the
        // cache back for, each led through the install.
        const many = Array.from({ length: 200 }, (_, each) => `many/${each}.ts`);
        const led = {
            ...Object.fromEntries(many.map((name) => [`packages/kit/src/${name}`, `import "@t/tool";\n`])),
            "packages/kit/src/index.ts": `${many.map((name) => `import "./${name}";\n`).join("")}export const kit = 1;\n`,
        };
        const [base, asking] = off.includes(RESOLVER) ? [{ ...led, ...UNUSING }, USING] : [UNUSING, UNUSING];
        const snapshot = lentBy(at, { ...PUBLISHING, ...base }, { ...PUBLISHING, ...asking });
        lendKnip(snapshot, (shipped, knip) => cpSync(shipped, knip, { recursive: true }));
        const shipped = preloaded(snapshot, join(at, "own"));
        assert.deepEqual(shipped.off, []);

        // As a release that renamed it would ship it: in every module's text and in their file names, still whole.
        const dist = join(realpathSync(join(snapshot, "node_modules")), "knip/dist");
        for (const path of readdirSync(dist, { recursive: true }).filter((each) => each.endsWith(".js"))) {
            const text = readFileSync(join(dist, path), "utf8");
            if (text.includes(moved) || `/${path}`.includes(moved)) {
                rmSync(join(dist, path));
                writeFileSync(join(dist, `/${path}`.replace(moved, to)), text.replaceAll(moved, to));
            }
        }
        const unhooked = findingsOf(join(snapshot, "node_modules/knip/bin/knip.js"), snapshot, []);
        assert.ok(unhooked.some((line) => line.endsWith("undeclared-one")));
        assert.equal(isDeepStrictEqual(unhooked, shipped.said), !off.includes(RESOLVER), "the resolver's shortcut would show");
        const answers = readdirSync(join(at, "own")).find((name) => name.startsWith("published-"));
        if (off.includes(PUBLISHED)) {
            // A kept answer that only the shortcut would read.
            written(join(at, "cache"), {
                [answers]: readFileSync(join(at, "own", answers), "utf8").replaceAll("undeclared-one", "undeclared-ghost"),
            });
        }
        const over = preloaded(snapshot, join(at, "cache"));
        assert.deepEqual([over.off, over.said], [off, unhooked]);

        // And the check says and exits as over a preload that does nothing, where knip fails too.
        for (const path of ["_tools/checks/dead-code.mjs", "_tools/checks/lib", "_tools/constants/src"]) {
            cpSync(join(repository, path), join(snapshot, path), { recursive: true });
        }
        const check = (cache) => {
            const env = { ...process.env, XDG_CACHE_HOME: join(at, cache) };
            const { status, stdout, stderr } = spawnSync(process.execPath, [join(snapshot, "_tools/checks/dead-code.mjs")], {
                cwd: snapshot,
                encoding: "utf8",
                env,
            });
            return { status, stdout, stderr };
        };
        const broken = (cache) => {
            written(snapshot, { "knip.json": `{ "entry": [` });
            const answer = check(cache);
            written(snapshot, { "knip.json": LENT["knip.json"] });
            return answer;
        };
        const hooked = [check("hooked"), broken("hooked")];
        written(snapshot, { "_tools/checks/lib/knip-preload.mjs": "" });
        assert.deepEqual(hooked, [check("plain"), broken("plain")]);
        assert.deepEqual(
            hooked.map(({ status }) => status),
            [1, 2],
        );

        // Entries written meanwhile name the lender's files. Once the shortcut is back they are not believed, and are
        // written anew rather than read again every run.
        const leadAway = () => {
            const entries = readdirSync(join(at, "cache")).find((name) => name.startsWith("root-"));
            const [, analyses] = deserialize(readFileSync(join(at, "cache", entries)));
            return [...analyses.values()].filter(({ data }) => [...data.imports.internal.keys()].some((path) => path.startsWith(join(at, "lender/"))))
                .length;
        };
        assert.equal(leadAway() >= 200, off.includes(RESOLVER));
        rmSync(join(snapshot, "node_modules/knip"), { recursive: true, force: true });
        symlinkSync(realpathSync(join(repository, "node_modules/knip")), join(snapshot, "node_modules/knip"));
        rmSync(join(at, "cache", answers), { force: true });
        const back = preloaded(snapshot, join(at, "cache"));
        assert.deepEqual([back.off, back.said, leadAway()], [[], shipped.said, 0]);
    });
}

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
    assert.deepEqual(
        folders.filter((each) => existsSync(each)),
        [folders[0], ...folders.slice(8, 20).filter((each) => each !== folders[9])],
    );
});
