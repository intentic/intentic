// Pins which crates a change set touches, which baselines a change may lower, and which derived files it writes again,
// since the derived writers run unasked after every land, where it wrote (`--only derived`), and the rest by hand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CHECKS } from "../../checks/manifest.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { adoptedOf, allowanceOf, tightenedOf } from "../../checks/lib/ratchet.mjs";
import { crates, DERIVED, fixChange, ratchetsFor, touchedCrates, writeDerived } from "./fixers.mjs";
import { touchesTables } from "../tools/layer-tables.mjs";
import { oxlintIn } from "../../oxlint/added.mjs";

test("a crate is touched only by a path inside it, and build output is never walked", () => {
    const root = mkdtempSync(join(tmpdir(), "crates-"));
    try {
        for (const dir of ["app/src-tauri", "tools/ic", "node_modules/dep", "app/target/x"]) {
            mkdirSync(join(root, dir), { recursive: true });
            writeFileSync(join(root, dir, "Cargo.toml"), "[package]\n");
        }
        assert.deepEqual(crates(root).sort(), ["app/src-tauri", "tools/ic"]);
        assert.deepEqual(touchedCrates(root, ["tools/ic/src/main.rs", "tools/icing/x.rs", "README.md"]), ["tools/ic"]);
        assert.deepEqual(touchedCrates(root, []), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a layers table is regenerated only for a layers.json or a README beside one", async () => {
    const root = mkdtempSync(join(tmpdir(), "layers-"));
    try {
        mkdirSync(join(root, "pkg/src"), { recursive: true });
        mkdirSync(join(root, "plain"), { recursive: true });
        writeFileSync(join(root, "pkg/layers.json"), "{}");
        assert.equal(touchesTables(root, "pkg/layers.json"), true);
        assert.equal(touchesTables(root, "pkg/README.md"), true);
        assert.equal(touchesTables(root, "plain/README.md"), false);
        assert.equal(touchesTables(root, "pkg/src/a.ts"), false);
        // Nothing in scope runs nothing; in scope, a tree without the check has nothing to write.
        assert.deepEqual(await writeDerived(root, ["plain/README.md"]), []);
        assert.deepEqual(await writeDerived(root, ["pkg/layers.json"]), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a derived file is written again only for its own sources, and counts only when its writer moved it", async () => {
    const root = mkdtempSync(join(tmpdir(), "derived-"));
    const out = join(root, "_sandbox/sandbox/src/app-raw-routes.ts");
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        // No writer in the tree: nothing to run, whatever changed.
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/app.ts"]), []);
        mkdirSync(join(root, "_sandbox/sandbox/scripts"), { recursive: true });
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(join(root, "_sandbox/sandbox/scripts/write-indexes.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(out)}, "routes\\n");\n`);
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/README.md", "docs/a.md"]), []);
        assert.throws(() => readFileSync(out), { code: "ENOENT" });
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/app.ts"]), ["daemon indexes"]);
        assert.equal(readFileSync(out, "utf8"), "routes\n");
        // Idempotent: the same sources write the same file, which is no move.
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/app.ts"]), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// After a land the sandbox runs the tracked half under the repo lock and the rest once it is released (rederive.ts), so
// a commit waits only for what it carries. A writer of tracked files misfiled as untracked would race that commit.
test("only a writer that declares no tracked file is untracked, and each half of `derived` runs only its own writers", async () => {
    for (const writer of DERIVED.filter((candidate) => candidate.tracked === false)) {
        assert.deepEqual(writer.writes, [], writer.id);
    }
    assert.deepEqual(DERIVED.filter((writer) => writer.tracked === false).map(({ id }) => id), ["dist"]);
    const root = mkdtempSync(join(tmpdir(), "derived-halves-"));
    const routes = join(root, "_sandbox/sandbox/src/app-raw-routes.ts");
    const built = join(root, "built.txt");
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        writeFileSync(join(root, ".gitignore"), "built.txt\n");
        mkdirSync(join(root, "_sandbox/sandbox/scripts"), { recursive: true });
        mkdirSync(dirname(routes), { recursive: true });
        mkdirSync(join(root, "_tools/scripts/build"), { recursive: true });
        writeFileSync(join(root, "_sandbox/sandbox/scripts/write-indexes.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(routes)}, "routes\\n");\n`);
        writeFileSync(join(root, "_tools/scripts/build/dist-rebuild.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(built)}, "dist\\n");\n`);
        const changed = ["_sandbox/sandbox/src/app.ts"];
        assert.deepEqual(await fixChange(root, changed, "derived:tracked"), { ran: ["daemon indexes"], wrote: ["_sandbox/sandbox/src/app-raw-routes.ts"] });
        assert.throws(() => readFileSync(built), { code: "ENOENT" });
        // The build half reports nothing: what it writes is nothing git tracks.
        assert.deepEqual(await fixChange(root, changed, "derived:untracked"), { ran: [], wrote: [] });
        assert.equal(readFileSync(built, "utf8"), "dist\n");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// A person's Commit after a land waits for these, so writers of disjoint files run at once; the shapes freeze reads the
// registry the daemon's indexes write, so it starts only once they are done. The two first meet: each waits a while
// for the other to show up, which run one after the other would never do.
test("writers of disjoint files run together, and one reading another's output runs after it", async () => {
    const root = mkdtempSync(join(tmpdir(), "derived-together-"));
    const met = join(root, "met");
    const lock = join(root, "_shared/sandbox-contract/contract.lock.json");
    const routes = join(root, "_sandbox/sandbox/src/app-raw-routes.ts");
    const frozen = join(root, "_sandbox/sandbox/src/store/generated/state-shapes.json");
    const meeting = (me, other, out) =>
        [
            `import { existsSync, mkdirSync, writeFileSync } from "node:fs";`,
            `mkdirSync(${JSON.stringify(met)}, { recursive: true });`,
            `writeFileSync(${JSON.stringify(join(met, me))}, "");`,
            `const until = Date.now() + 5000;`,
            `while (!existsSync(${JSON.stringify(join(met, other))}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`,
            `writeFileSync(${JSON.stringify(out)}, existsSync(${JSON.stringify(join(met, other))}) ? "together\\n" : "alone\\n");`,
        ].join("\n");
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        for (const dir of ["_shared/sandbox-contract/scripts", "_sandbox/sandbox/scripts", "_sandbox/sandbox/src/store/shapes", "_sandbox/sandbox/src/store/generated"]) {
            mkdirSync(join(root, dir), { recursive: true });
        }
        writeFileSync(join(root, "_shared/sandbox-contract/scripts/write-lock.mjs"), meeting("lock", "indexes", lock));
        writeFileSync(join(root, "_sandbox/sandbox/scripts/write-indexes.mjs"), meeting("indexes", "lock", routes));
        // What the freeze found of the registry when it started.
        writeFileSync(
            join(root, "_sandbox/sandbox/src/store/shapes/write-state-shapes.ts"),
            `import { existsSync, readFileSync, writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(frozen)}, existsSync(${JSON.stringify(routes)}) ? readFileSync(${JSON.stringify(routes)}, "utf8") : "no registry\\n");\n`,
        );
        const ran = await writeDerived(root, ["_shared/sandbox-contract/src/a.ts", "_sandbox/sandbox/src/a.ts"], new Set(["contract lock", "daemon indexes", "state shapes"]));
        assert.deepEqual(ran, ["contract lock", "daemon indexes", "state shapes"]);
        assert.equal(readFileSync(lock, "utf8"), "together\n");
        assert.equal(readFileSync(routes, "utf8"), "together\n");
        assert.equal(readFileSync(frozen, "utf8"), "together\n");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// The freeze loads a thousand modules to find, for nearly every daemon land, that none of them moved. Its `fresh` check
// says so in a tenth of the time, and a check that is missing or cannot tell runs the writer.
test("a writer whose own check says it would write nothing is not run, and one it cannot vouch for is", async () => {
    const root = mkdtempSync(join(tmpdir(), "derived-fresh-"));
    const frozen = join(root, "_sandbox/sandbox/src/store/generated/state-shapes.json");
    const fresh = join(root, "_sandbox/sandbox/scripts/state-freeze-fresh.mjs");
    const only = new Set(["state shapes"]);
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        for (const dir of ["scripts", "src/store/shapes", "src/store/generated"]) {
            mkdirSync(join(root, "_sandbox/sandbox", dir), { recursive: true });
        }
        writeFileSync(join(root, "_sandbox/sandbox/src/store/shapes/write-state-shapes.ts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(frozen)}, "frozen\\n");\n`);
        writeFileSync(fresh, "process.exit(0);\n");
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/a.ts"], only), []);
        assert.throws(() => readFileSync(frozen), { code: "ENOENT" });
        writeFileSync(fresh, "process.exit(1);\n");
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/a.ts"], only), ["state shapes"]);
        assert.equal(readFileSync(frozen, "utf8"), "frozen\n");
        // A test file is no source of any of them.
        rmSync(frozen);
        assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/src/a.test.ts", "_shared/sandbox-contract/src/b.testing.ts"]), []);
        assert.throws(() => readFileSync(frozen), { code: "ENOENT" });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("extension schemas and generator changes refresh the wire lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "derived-contract-"));
    const contract = join(root, "_shared/sandbox-contract");
    const out = join(contract, "contract.lock.json");
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        mkdirSync(join(contract, "scripts"), { recursive: true });
        writeFileSync(join(contract, "scripts/write-lock.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync("contract.lock.json", "updated\\n");\n`);
        assert.deepEqual(await writeDerived(root, ["_shared/extension-manifest/README.md"]), []);
        for (const source of [
            "_shared/extension-manifest/src/points/settings.ts",
            "_shared/sandbox-contract/scripts/write-lock.mjs",
            "_tools/scripts/verify/fixers.mjs",
        ]) {
            rmSync(out, { force: true });
            assert.deepEqual(await writeDerived(root, [source]), ["contract lock"]);
            assert.equal(readFileSync(out, "utf8"), "updated\n");
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// The two halves of one declaration: .gitattributes keeps every land and rebase off a derived file, and DERIVED is what
// writes it again. A marked file nothing writes would never reach a tree again; a written file left unmarked would be
// merged as text, the conflict this exists to end (contract.lock.json, 21 refused lands in two weeks of October).
test("every file .gitattributes marks derived has a writer, and every writer's file is marked", () => {
    const root = repoRoot(import.meta.url);
    const marked = spawnSync("git", ["ls-files", "-z", "--", ":(attr:merge=derived)"], { cwd: root, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
    assert.deepEqual(marked.toSorted(), DERIVED.flatMap((writer) => writer.writes).toSorted());
});

test("every check that keeps a baseline says so in the manifest, so the fixers can tighten it", () => {
    const checks = join(repoRoot(import.meta.url), "_tools/checks");
    const keeping = CHECKS.filter((check) => /\bratchet\(/.test(readFileSync(join(checks, check.file), "utf8")));
    assert.deepEqual(CHECKS.filter((check) => check.ratchet === true), keeping);
    // A rule over one file is held to the base commit and keeps none.
    assert.deepEqual(keeping.filter((check) => check.scoped === true), []);
});

test("a change asks only the baselines whose check reads a path of it, and an empty one asks none", () => {
    const ids = (changed) => ratchetsFor(changed).map(({ id }) => id);
    assert.deepEqual(ids([]), []);
    assert.equal(ids(["_editor/web/src/main.ts"]).includes("dead-code"), true);
    assert.equal(ids(["docs/architecture/topology.md"]).includes("dead-code"), false);
});

test("tightening lowers every entry the tree has beaten, keeps a recorded reason, and drops an entry at zero", () => {
    const baseline = { "a.ts": 3, "b.ts": 2, "c.ts": "one, because", "d.ts": { count: 4, why: "grown on purpose" }, "e.ts": 5 };
    const found = new Map([
        ["a.ts", 1],
        ["b.ts", 1],
        ["d.ts", 2],
        ["e.ts", 5],
    ]);
    const { next, lowered } = tightenedOf(baseline, found);
    assert.deepEqual(next, { "a.ts": 1, "b.ts": 1, "d.ts": { count: 2, why: "grown on purpose" }, "e.ts": 5 });
    assert.deepEqual(lowered, ["a.ts: 3 → 1", "b.ts: 2 → 1", "c.ts: 1 → 0", "d.ts: 4 → 2"]);
    // A reasoned count lowered to one keeps the reason alone, which allows exactly one.
    assert.deepEqual(tightenedOf({ "d.ts": { count: 4, why: "w" } }, new Map([["d.ts", 1]])).next, { "d.ts": "w" });
});

test("adoption records the stated reason on every entry it raises and nowhere else", () => {
    const baseline = { "a.ts": 2, "b.ts": "standing edge", "c.ts": 1 };
    const found = new Map([
        ["a.ts", 4],
        ["b.ts", 1],
        ["c.ts", 1],
        ["n.ts", 1],
    ]);
    assert.deepEqual(Object.fromEntries(adoptedOf(baseline, found, "why")), {
        "a.ts": { count: 4, why: "why" },
        "b.ts": "standing edge",
        "c.ts": 1,
        "n.ts": "why",
    });
    assert.deepEqual([undefined, 3, "r", { count: 5, why: "r" }].map(allowanceOf), [0, 3, 1, 5]);
});

test("the worktree entry refuses without a tree and one change list, and answers what ran and wrote as JSON", async () => {
    const script = join(repoRoot(import.meta.url), "_tools/scripts/verify/fixers.mjs");
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    assert.equal(run("--paths", "a.ts").status, 2);
    assert.equal(run("--worktree", tmpdir(), "--paths", "a.ts").status, 2);
    assert.equal(run("--worktree", ".", "--paths", "a.ts", "--since", "HEAD").status, 2);
    assert.equal(run("--worktree", repoRoot(import.meta.url), "--paths", "a.ts", "--only", "rustfmt").status, 2);
    // The two halves a land runs, each its own value; nothing in a.ts calls for a writer.
    for (const half of ["derived:tracked", "derived:untracked"]) {
        const answered = run("--worktree", repoRoot(import.meta.url), "--paths", "a.ts", "--only", half);
        assert.equal(answered.status, 0, half);
        assert.deepEqual(JSON.parse(answered.stdout), { ran: [], wrote: [] });
    }
    const root = mkdtempSync(join(tmpdir(), "fix-change-"));
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        writeFileSync(join(root, "README.md"), "x\n");
        // Nothing the change touched has a fixer, so nothing runs and nothing is written, however often it is asked.
        assert.deepEqual(await fixChange(root, ["README.md"]), { ran: [], wrote: [] });
        assert.deepEqual(await fixChange(root, ["README.md"]), { ran: [], wrote: [] });
        // What runs after a land: the derived writers alone, so a crate it touched is not formatted there.
        mkdirSync(join(root, "c/src"), { recursive: true });
        writeFileSync(join(root, "c/Cargo.toml"), '[package]\nname = "c"\nversion = "0.0.0"\nedition = "2021"\n');
        writeFileSync(join(root, "c/src/lib.rs"), "pub fn  f( ){}\n");
        assert.deepEqual(await fixChange(root, ["c/src/lib.rs"], "derived"), { ran: [], wrote: [] });
        assert.equal(readFileSync(join(root, "c/src/lib.rs"), "utf8"), "pub fn  f( ){}\n");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// The import map's shims are the host's half of every name a bundle links: a name joining the kit (names.mjs) or the API
// writes them again, where Await, Section and useLoaded once joined with no shim exporting them.
test("a name joining the kit or the API writes the extension shims again", () => {
    const shims = DERIVED.find((writer) => writer.id === "extension shims");
    assert.ok(shims !== undefined);
    for (const source of ["_shared/extension-ui/names.mjs", "_shared/extension-api/src/loaded.ts", "_shared/extension-manifest/src/index.ts"]) {
        assert.equal(shims.wants(".", source), true, source);
    }
    assert.equal(shims.wants(".", "_shared/extension-ui/README.md"), false);
});

// Both formatters are real here: skipped where either is missing (preflight's image has no cargo and no install).
const formatters = spawnSync("cargo", ["fmt", "--version"]).status === 0 && oxlintIn(repoRoot(import.meta.url)) !== undefined;
test("--only format runs the formatters on what the change touched and nothing else", { skip: !formatters && "no rustfmt or no oxlint here" }, async () => {
    const root = mkdtempSync(join(tmpdir(), "fix-format-"));
    try {
        spawnSync("git", ["init", "-q"], { cwd: root });
        mkdirSync(join(root, "c/src"), { recursive: true });
        writeFileSync(join(root, "c/Cargo.toml"), '[package]\nname = "c"\nversion = "0.0.0"\nedition = "2021"\n');
        writeFileSync(join(root, "c/src/lib.rs"), "pub fn  f( ){}\n");
        // A rule whose fix oxlint applies as safe, so `--fix` writes it; the change touches a.mjs and not b.mjs.
        writeFileSync(join(root, ".oxlintrc.json"), '{"rules":{"prefer-const":"error"}}\n');
        writeFileSync(join(root, "a.mjs"), "export const f = () => {\n    let a = 1;\n    return a;\n};\n");
        writeFileSync(join(root, "b.mjs"), "export const g = () => {\n    let b = 1;\n    return b;\n};\n");
        // Committed, as on main: what the fixers wrote is told from what the commit holds.
        spawnSync("git", ["add", "-A"], { cwd: root });
        spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base"], { cwd: root });
        const { ran, wrote } = await fixChange(root, ["c/src/lib.rs", "a.mjs"], "format");
        assert.deepEqual(ran, ["rustfmt", "oxlint --fix"]);
        assert.deepEqual(wrote, ["a.mjs", "c/src/lib.rs"]);
        assert.equal(readFileSync(join(root, "c/src/lib.rs"), "utf8"), "pub fn f() {}\n");
        assert.match(readFileSync(join(root, "a.mjs"), "utf8"), /const a = 1;/);
        // Untouched by the change, so untouched by the fixers.
        assert.match(readFileSync(join(root, "b.mjs"), "utf8"), /let b = 1;/);
        assert.deepEqual(await fixChange(root, ["c/src/lib.rs", "a.mjs"], "format"), { ran: [], wrote: [] });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
