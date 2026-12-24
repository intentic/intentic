// Pins what the one runner charges a change with (lib/file-rules.mjs): a finding its file did not hold at the base
// commit, wherever the file has moved since, and nothing the base already held.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { judgeFiles } from "./file-rules.mjs";

// A git run from inside a hook or the turn check inherits its GIT_DIR and GIT_INDEX_FILE.
for (const name of Object.keys(process.env).filter((each) => each.startsWith("GIT_"))) {
    delete process.env[name];
}

const scratch = mkdtempSync(join(tmpdir(), "file-rules-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Rules as small as the cases need: `smell` finds BAD, main holds findings of `standing`, `listed` finds the words
// list.txt names, which a change to list.txt asks about word.txt, `lone` is the whole tree's, `blind` reads
// less than it should here, and `broken` throws.
writeFileSync(
    join(scratch, "rules.mjs"),
    `const bad = { subjects: (path) => path.endsWith(".js"), patterns: [{ reach: /BAD/g, why: () => "smells" }], heading: "a smell" };
const words = (tree) => (tree.read("list.txt") ?? "").split("\\n").filter((word) => word !== "");
export const rules = [
    { ...bad, id: "smell" },
    { ...bad, id: "standing", standing: true },
    {
        id: "listed",
        subjects: (path) => path === "word.txt",
        crossFile: true,
        brings: (path) => (path === "list.txt" ? ["word.txt"] : []),
        find: (text, path, { tree }) => words(tree).filter((word) => text.includes(word)).map((word) => ({ index: text.indexOf(word), why: "says " + word })),
        heading: "a listed word",
    },
    {
        id: "lone",
        subjects: (path) => path === "list.txt",
        crossFile: true,
        whole: (tree) => words(tree).filter((word) => !(tree.read("word.txt") ?? "").includes(word)).map((word) => ({ path: "list.txt", why: word + " is said nowhere" })),
        heading: "a word nothing says",
    },
    { ...bad, id: "blind", partial: () => "not parsed: no install" },
    { id: "broken", subjects: () => true, find: () => { throw new Error("no parser here"); }, heading: "" },
];
`,
);
const entry = (id) => ({ id, file: relative(join(import.meta.dirname, ".."), join(scratch, "rules.mjs")), gate: "tidy" });

const write = (root, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
};
// A repository holding `files` in one commit, which is `base`.
const repo = (files) => {
    const root = mkdtempSync(join(scratch, "repo-"));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    write(root, files);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    return { root, git, base: git("rev-parse", "HEAD") };
};
const judge = async (root, id, asked = {}) => (await judgeFiles({ checks: [entry(id)], root, ...asked }))[0];
const added = async (root, id, asked) => (await judge(root, id, asked)).added;

const LINES = "const a = 1;\nconst b = 2;\nconst c = 3;\n";

test("without a base every finding fails, except of a rule main holds findings of, which is not asked", async () => {
    const { root } = repo({ "a.js": `${LINES}BAD;\n`, "b.js": LINES });
    const smell = await judge(root, "smell");
    assert.deepEqual([smell.ok, smell.stderr], [false, "a smell:\n  - a.js:4  smells\n"]);
    const standing = await judge(root, "standing");
    assert.deepEqual([standing.ok, standing.stdout], [true, "standing: main holds findings of this rule, so it is judged only against --base (--standing lists them all)\n"]);
    assert.equal((await judge(root, "standing", { every: true })).ok, false);
});

test("against a base only what a file did not hold there is charged, however little the tree holds of it", async () => {
    const { root, base } = repo({ "a.js": `${LINES}BAD;\nBAD + 1;\n`, "b.js": LINES });
    assert.deepEqual(await added(root, "smell", { base }), []);
    // One finding gone from a.js pays for none in b.js.
    write(root, { "a.js": `${LINES}BAD;\n`, "b.js": `BAD;\n${LINES}` });
    assert.deepEqual(await added(root, "smell", { base }), ["  - b.js:1  smells"]);
    // Moved down its file, or its line edited, it is the base's; a second one beside it is not.
    write(root, { "a.js": `${LINES}${LINES}BAD + 1;\nBAD + 2;\nBAD;\n`, "b.js": LINES });
    assert.deepEqual(await added(root, "smell", { base }), ["  - a.js:8  smells"]);
});

test("a finding follows its file to a new name, and a copy's is new", async () => {
    const { root, git, base } = repo({ "a.js": `${LINES}BAD;\n` });
    mkdirSync(join(root, "sub"));
    renameSync(join(root, "a.js"), join(root, "sub/a.js"));
    git("add", "-A");
    assert.deepEqual(await added(root, "smell", { base }), []);
    write(root, { "copy.js": `${LINES}BAD;\n`, "sub/a.js": `${LINES}BAD;\nBAD || 0;\n` });
    assert.deepEqual((await added(root, "smell", { base })).toSorted(), ["  - copy.js:4  smells", "  - sub/a.js:5  smells"]);
});

test("a new file is read before it is added, an ignored one never, and paths narrow the run to those named", async () => {
    const { root, base } = repo({ ".gitignore": "out.js\n", "a.js": LINES });
    write(root, { "out.js": "BAD;\n", "new.js": "BAD;\n", "a.js": "BAD;\n" });
    assert.deepEqual((await added(root, "smell", { base })).toSorted(), ["  - a.js:1  smells", "  - new.js:1  smells"]);
    assert.deepEqual(await added(root, "smell", { base, paths: ["a.js", "gone.js"] }), ["  - a.js:1  smells"]);
});

test("a rule that reads a second file judges the base by the one it had, and is asked about the files that one moves", async () => {
    const { root, base } = repo({ "word.txt": "red green\n", "list.txt": "red\n" });
    write(root, { "list.txt": "red\ngreen\n" });
    assert.deepEqual(await added(root, "listed", { base }), ["  - word.txt:1  says green"]);
    assert.deepEqual(await added(root, "listed", { base, paths: ["list.txt"] }), ["  - word.txt:1  says green"]);
});

test("a finding only the whole tree shows is asked of a whole-tree run, and compared file by file too", async () => {
    const { root, base } = repo({ "word.txt": "red\n", "list.txt": "red\nblue\n" });
    write(root, { "list.txt": "red\nblue\npink\n" });
    assert.deepEqual(await added(root, "lone", { base }), ["  - list.txt  pink is said nowhere"]);
    assert.deepEqual(await added(root, "lone", { base, paths: ["list.txt"] }), []);
});

test("a rule that throws could not measure, and stops no other", async () => {
    const { root } = repo({ "a.js": "BAD;\n" });
    const [broken, smell, missing] = await judgeFiles({ checks: [entry("broken"), entry("smell"), entry("nameless")], root });
    assert.deepEqual([broken.measured, broken.ok, missing.measured], [false, false, false]);
    assert.match(broken.stderr, /no parser here/);
    assert.match(missing.stderr, /exports no rule named nameless/);
    assert.equal(smell.stderr, "a smell:\n  - a.js:1  smells\n");
});

test("a rule that read less than it should here says so on its pass line", async () => {
    const { root } = repo({ "a.js": LINES });
    assert.match((await judge(root, "blind")).stdout, /not parsed: no install/u);
});

test("a base git does not hold is refused, never read as a tree that held no finding", async () => {
    const { root } = repo({ "a.js": "BAD;\n" });
    await assert.rejects(judge(root, "smell", { base: "0123456789012345678901234567890123456789" }), /cannot list/);
});
