// What the per-edit hook (_tools/oxlint/lint-edit.mjs) answers: which of a file's problems are the edit's, the fixes it
// makes, and that oxlint run in its own process (in-process.mjs) says what the command does. Skipped where oxlint is not
// installed, as the hook itself has nothing to run there.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { oxlintIn, PLUGINS_CONFIG } from "../../oxlint/added.mjs";
import { repoRoot } from "../../constants/src/node.mjs";

const ROOT = repoRoot(import.meta.url);
const OXLINT = oxlintIn(ROOT);
const skip = OXLINT === undefined;

const base = mkdtempSync(join(tmpdir(), "lint-edit-test-"));
after(() => rmSync(base, { recursive: true, force: true }));

// A checkout of its own whose one rule set reports `debugger` and fixes `==` to `===`, holding `files` in its one commit.
const checkout = (files) => {
    const root = mkdtempSync(join(base, "repo-"));
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    write(".oxlintrc.json", JSON.stringify({ categories: { correctness: "off" }, rules: { "no-debugger": "error", "eqeqeq": "error" }, ignorePatterns: ["made/**"] }));
    Object.entries(files).forEach(([path, text]) => write(path, text));
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first");
    const edited = (path) => {
        const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, "_tools/oxlint/lint-edit.mjs"), join(root, path)], {
            encoding: "utf8",
            env: { ...process.env, XDG_CACHE_HOME: join(base, "cache") },
        });
        return { status, stdout, stderr };
    };
    return { root, git, write, edited, read: (path) => readFileSync(join(root, path), "utf8") };
};

const SILENT = { status: 0, stdout: "", stderr: "" };

test("an edit answers for the problems it added, and for none the file already had", { skip }, () => {
    const { write, edited } = checkout({ "a.ts": "debugger;\nexport const a = 1;\n" });
    assert.deepEqual(edited("a.ts"), SILENT, "the file as committed");
    write("a.ts", "export const b = 2;\ndebugger;\nexport const a = 1;\n");
    assert.deepEqual(edited("a.ts"), SILENT, "a problem it had, a line further down");
    write("a.ts", "debugger;\nexport const a = 1;\ndebugger;\n");
    const { status, stdout, stderr } = edited("a.ts");
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.match(stderr, /^oxlint: 1 new problem in a\.ts/u);
    assert.match(stderr, /a\.ts:\d+:\d+ {2}eslint\(no-debugger\)/u);
});

test("a new file answers for all of it, and a moved one for what it gained since", { skip }, () => {
    const { git, write, edited } = checkout({ "old.ts": "debugger;\nexport const a = 1;\nexport const b = 2;\nexport const c = 3;\n" });
    write("new.ts", "debugger;\n");
    assert.match(edited("new.ts").stderr, /1 new problem in new\.ts/u);
    git("mv", "old.ts", "moved.ts");
    assert.deepEqual(edited("moved.ts"), SILENT);
    write("moved.ts", "debugger;\nexport const a = 1;\nexport const b = 2;\nexport const c = 3;\ndebugger;\n");
    assert.match(edited("moved.ts").stderr, /1 new problem in moved\.ts/u);
});

test("what oxlint can fix is fixed and not reported, and a file no rule set reads is left alone", { skip }, () => {
    const { write, edited, read } = checkout({ "a.ts": "export const a = 1;\n" });
    write("a.ts", "export const same = (a: string) => typeof a == 'string';\n");
    assert.deepEqual(edited("a.ts"), SILENT);
    assert.equal(read("a.ts"), "export const same = (a: string) => typeof a === 'string';\n");
    write("made/a.ts", "debugger;\n");
    assert.deepEqual(edited("made/a.ts"), SILENT);
    assert.deepEqual(edited("missing.ts"), SILENT);
    write("notes.md", "debugger;\n");
    assert.deepEqual(edited("notes.md"), SILENT);
});

test("oxlint run in this process reports what its command does, each time it is asked", { skip }, () => {
    const file = join(base, "judged.ts");
    const args = ["--threads", "1", "-c", join(ROOT, PLUGINS_CONFIG), "-f", "json", "--no-error-on-unmatched-pattern", "--report-unused-disable-directives", file];
    // Asked of two versions of one file in one process, as the hook asks of the file it was handed and of HEAD's.
    const versions = ["export const STATE_SHAPES = 1;\ndebugger;\n", "export const f = (a: any) => { if (a) { if (a.b) { if (a.c) { if (a.d) { return 1; } } } } };\n"];
    const script = `import { writeFileSync } from "node:fs";
import { lintHere } from ${JSON.stringify(new URL("../../oxlint/in-process.mjs", import.meta.url).href)};
const { oxlint, checkout, file, args, versions } = JSON.parse(process.argv[1]);
const said = [];
for (const text of versions) {
    writeFileSync(file, text);
    said.push(await lintHere(oxlint, checkout, args));
}
process.stderr.write(JSON.stringify(said));`;
    const { stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify({ oxlint: OXLINT, checkout: ROOT, file, args, versions })], { encoding: "utf8" });
    // `start_time` is how long the run took, the one thing that differs between two of the same file.
    const told = (text) => ({ ...JSON.parse(text), start_time: undefined });
    const here = JSON.parse(stderr).map(told);
    const command = versions.map((text) => {
        writeFileSync(file, text);
        return told(spawnSync(OXLINT, args, { cwd: ROOT, encoding: "utf8" }).stdout);
    });
    assert.ok(command.every(({ diagnostics }) => diagnostics.length > 0));
    assert.deepEqual(here, command);
});
