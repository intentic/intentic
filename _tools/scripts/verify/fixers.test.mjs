// Pins which crates a change set touches, which baselines a change may lower, and which derived files it writes again,
// since the derived writers run unasked after every land, where it wrote (`--only derived`), and the rest by hand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { CHECKS } from "../../checks/manifest.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { adoptedOf, allowanceOf, tightenedOf } from "../../checks/lib/ratchet.mjs";
import { crates, DERIVED, fixChange, ratchetsFor, touchedCrates, writeDerived } from "./fixers.mjs";
import { oxlintIn } from "../../oxlint/added.mjs";

// A checkout holding `files`, removed when this file ends.
const made = [];
after(() => made.forEach((root) => rmSync(root, { recursive: true, force: true })));
const checkout = (files) => {
    const root = mkdtempSync(join(tmpdir(), "fixers-"));
    made.push(root);
    spawnSync("git", ["init", "-q"], { cwd: root });
    write(root, files);
    return root;
};
const write = (root, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
};
const read = (root, path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined);

const INDEXES = "_sandbox/sandbox/scripts/write-indexes.mjs";
const ROUTES = "_sandbox/sandbox/src/app-raw-routes.ts";
const FREEZE = "_sandbox/sandbox/src/store/shapes/write-state-shapes.ts";
const FROZEN = "_sandbox/sandbox/src/store/generated/state-shapes.json";
const WRITE_LOCK = "_shared/sandbox-contract/scripts/write-lock.mjs";
const LOCK = "_shared/sandbox-contract/contract.lock.json";
const DAEMON_CHANGE = ["_sandbox/sandbox/src/a.ts"];
// A stand-in writer: writes `text` to `out`, which is relative to the checkout as the writer's own path is.
const writing = (writer, out, text) => {
    const to = relative(dirname(writer), out);
    return `import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync(new URL(${JSON.stringify(`${dirname(to)}/`)}, import.meta.url), { recursive: true });\nwriteFileSync(new URL(${JSON.stringify(to)}, import.meta.url), ${JSON.stringify(text)});\n`;
};

test("a crate is touched only by a path inside it, and build output is never walked", () => {
    const root = checkout(Object.fromEntries(["app/src-tauri", "tools/ic", "node_modules/dep", "app/target/x"].map((dir) => [`${dir}/Cargo.toml`, "[package]\n"])));
    assert.deepEqual(crates(root).sort(), ["app/src-tauri", "tools/ic"]);
    assert.deepEqual(touchedCrates(root, ["tools/ic/src/main.rs", "tools/icing/x.rs", "README.md"]), ["tools/ic"]);
});

test("a derived file is written again only for its own sources, and counts only when its writer moved it", async () => {
    // No writer in the tree: nothing to run, whatever changed.
    assert.deepEqual(await writeDerived(checkout({}), DAEMON_CHANGE), []);
    const root = checkout({ [INDEXES]: writing(INDEXES, ROUTES, "routes\n") });
    assert.deepEqual(await writeDerived(root, ["_sandbox/sandbox/README.md", "docs/a.md", "_sandbox/sandbox/src/a.test.ts"]), []);
    assert.equal(read(root, ROUTES), undefined);
    assert.deepEqual(await writeDerived(root, DAEMON_CHANGE), ["daemon indexes"]);
    assert.equal(read(root, ROUTES), "routes\n");
    // Idempotent: the same sources write the same file, which is no move.
    assert.deepEqual(await writeDerived(root, DAEMON_CHANGE), []);
});

// After a land the sandbox runs the tracked half under the repo lock and the rest once it is released (rederive.ts), so
// a commit waits only for what it carries. A writer of tracked files misfiled as untracked would race that commit.
test("only the dist is untracked, and each half of `derived` runs only its own writers", async () => {
    assert.deepEqual(DERIVED.filter((writer) => writer.tracked === false).map(({ id, writes }) => [id, writes]), [["dist", []]]);
    const dist = "_tools/scripts/build/dist-rebuild.mjs";
    const root = checkout({ ".gitignore": "built.txt\n", [INDEXES]: writing(INDEXES, ROUTES, "routes\n"), [dist]: writing(dist, "built.txt", "dist\n") });
    assert.deepEqual(await fixChange(root, DAEMON_CHANGE, "derived:tracked"), { ran: ["daemon indexes"], wrote: [ROUTES] });
    assert.equal(read(root, "built.txt"), undefined);
    // The build half reports nothing: what it writes is nothing git tracks.
    assert.deepEqual(await fixChange(root, DAEMON_CHANGE, "derived:untracked"), { ran: [], wrote: [] });
    assert.equal(read(root, "built.txt"), "dist\n");
});

// A person's Commit after a land waits for these, so writers of disjoint files run at once; the shapes freeze reads the
// registry the daemon's indexes write, so it starts only once they are done. The two first meet: each waits a while
// for the other to show up, which run one after the other would never do.
test("writers of disjoint files run together, and one reading another's output runs after it", async () => {
    const root = checkout({ "met/.keep": "" });
    const meeting = (me, other, out) => `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
writeFileSync(${JSON.stringify(join(root, "met", me))}, "");
const until = Date.now() + 30_000;
while (!existsSync(${JSON.stringify(join(root, "met", other))}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
mkdirSync(dirname(${JSON.stringify(join(root, out))}), { recursive: true });
writeFileSync(${JSON.stringify(join(root, out))}, existsSync(${JSON.stringify(join(root, "met", other))}) ? "together\\n" : "alone\\n");
`;
    write(root, {
        [WRITE_LOCK]: meeting("lock", "indexes", LOCK),
        [INDEXES]: meeting("indexes", "lock", ROUTES),
        // Copies what it finds of the registry when it starts.
        [FREEZE]: `import { copyFileSync, mkdirSync } from "node:fs";\nmkdirSync(${JSON.stringify(dirname(join(root, FROZEN)))}, { recursive: true });\ncopyFileSync(${JSON.stringify(join(root, ROUTES))}, ${JSON.stringify(join(root, FROZEN))});\n`,
    });
    const ids = ["contract lock", "daemon indexes", "state shapes"];
    assert.deepEqual(await writeDerived(root, ["_shared/sandbox-contract/src/a.ts", ...DAEMON_CHANGE], new Set(ids)), ids);
    assert.deepEqual([LOCK, ROUTES, FROZEN].map((path) => read(root, path)), ["together\n", "together\n", "together\n"]);
});

// The freeze loads a thousand modules to find, for nearly every daemon land, that none of them moved. Its `fresh` check
// says so in a tenth of the time, and a check that is missing or cannot tell runs the writer.
test("a writer whose own check says it would write nothing is not run, and one it cannot vouch for is", async () => {
    const fresh = "_sandbox/sandbox/scripts/state-freeze-fresh.mjs";
    const root = checkout({ [FREEZE]: writing(FREEZE, FROZEN, "frozen\n"), [fresh]: "process.exit(0);\n" });
    assert.deepEqual(await writeDerived(root, DAEMON_CHANGE, new Set(["state shapes"])), []);
    assert.equal(read(root, FROZEN), undefined);
    write(root, { [fresh]: "process.exit(1);\n" });
    assert.deepEqual(await writeDerived(root, DAEMON_CHANGE, new Set(["state shapes"])), ["state shapes"]);
});

// The shims are the host's half of every name an extension's bundle links: Await, Section and useLoaded once joined the
// kit with no shim exporting them. The wire lock holds the extension manifest's schemas too.
test("what the extension shims and the wire lock are made of reaches their writers", () => {
    const wants = (id, path) => DERIVED.find((writer) => writer.id === id).wants(".", path);
    for (const [id, path, wanted] of [
        ["extension shims", "_shared/extension-ui/names.mjs", true],
        ["extension shims", "_shared/extension-api/src/loaded.ts", true],
        ["extension shims", "pnpm-lock.yaml", true],
        ["extension shims", "_editor/web/public/ext-shims/vue-query.js", true],
        ["extension shims", "_shared/extension-ui/README.md", false],
        ["contract lock", "_shared/extension-manifest/src/points/settings.ts", true],
        ["contract lock", WRITE_LOCK, true],
        ["contract lock", "_shared/extension-manifest/README.md", false],
    ]) {
        assert.equal(wants(id, path), wanted, `${id}: ${path}`);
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
    assert.equal(ids(["docs/guide/updates.md"]).includes("dead-code"), false);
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

// Both formatters are real here: skipped where either is missing (preflight's image has no cargo and no install).
const formatters = spawnSync("cargo", ["fmt", "--version"]).status === 0 && oxlintIn(repoRoot(import.meta.url)) !== undefined;
test("--only format runs the formatters on what the change touched and nothing else", { skip: !formatters && "no rustfmt or no oxlint here" }, async () => {
    const root = checkout({
        "c/Cargo.toml": '[package]\nname = "c"\nversion = "0.0.0"\nedition = "2021"\n',
        "c/src/lib.rs": "pub fn  f( ){}\n",
        // A rule whose fix oxlint applies as safe, so `--fix` writes it; the change touches a.mjs and not b.mjs.
        ".oxlintrc.json": '{"rules":{"prefer-const":"error"}}\n',
        "a.mjs": "export const f = () => {\n    let a = 1;\n    return a;\n};\n",
        "b.mjs": "export const g = () => {\n    let b = 1;\n    return b;\n};\n",
    });
    // Committed, as on main: what the fixers wrote is told from what the commit holds.
    spawnSync("git", ["add", "-A"], { cwd: root });
    spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base"], { cwd: root });
    assert.deepEqual(await fixChange(root, ["c/src/lib.rs", "a.mjs"], "format"), { ran: ["rustfmt", "oxlint --fix"], wrote: ["a.mjs", "c/src/lib.rs"] });
    assert.equal(read(root, "c/src/lib.rs"), "pub fn f() {}\n");
    assert.match(read(root, "b.mjs"), /let b = 1;/u, "untouched by the change");
    assert.deepEqual(await fixChange(root, ["c/src/lib.rs", "a.mjs"], "format"), { ran: [], wrote: [] });
});
