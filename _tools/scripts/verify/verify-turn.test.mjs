// Pins what the turn check says back to a conversation (verify-turn.mjs): only what its change added, one line per
// finding under the check that found it, and nothing at all for what main already fails, for what a check could not
// measure, or when there is no base to ask. The judging itself is pinned in turn-findings.test.mjs and
// measure-change.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { movedSince } from "../../checks/lib/tree.mjs";
import { indexWithNewFiles } from "../../checks/lib/new-files-index.mjs";
import { baseOf, checksAt, checksFor, LINES_PER_CHECK, run, runGuarded, SCOPED_FILES_MAX, turnReport } from "./verify-turn.mjs";

// Everything this file makes, and the base checkouts a run keeps for it (check-snapshot.mjs), removed when it ends.
const ownTmp = mkdtempSync(join(tmpdir(), "verify-turn-test-"));
process.env.TMPDIR = ownTmp;
process.env.XDG_CACHE_HOME = ownTmp;
after(() => rmSync(ownTmp, { recursive: true, force: true }));

// The shape _tools/checks/run.mjs emits per check.
const verdict = (id, gate, more = {}) => ({ id, file: `${id}.mjs`, gate, ok: false, measured: true, stdout: "", stderr: "", ms: 1, ...more });
const NOTHING = { mine: [], excused: [], unsure: [], theirs: [] };
const BASE = "7ffb812af5c0e7a1d2b3c4d5e6f708192a3b4c5d";

const repo = (branch = "main") => {
    const root = mkdtempSync(join(ownTmp, "repo-"));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const write = (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    const commit = (subject) => {
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", subject);
        return git("rev-parse", "HEAD");
    };
    // Stand-in checks: the manifest's entries as source, and the runner's body.
    const checks = (entries, runner) => {
        write("_tools/checks/manifest.mjs", `export const CHECKS = [${entries}];\n`);
        write("_tools/checks/run.mjs", runner);
    };
    git("init", "-q", "-b", branch);
    return { root, git, write, commit, checks };
};

// `fn` with what it wrote to stdout and stderr, passed explicitly so async runs never swallow node:test's own stdout.
const heard = async (fn) => {
    const said = { out: "", err: "" };
    const io = {
        out: (text) => {
            said.out += text;
        },
        err: (text) => {
            said.err += text;
        },
    };
    return { code: await fn(io), ...said };
};

test("each finding the change added is one line under its check, capped, and exits 1", () => {
    const tidy = verdict("dead-code", "tidy");
    const code = verdict("i18n-keys", "code");
    const many = Array.from({ length: LINES_PER_CHECK + 2 }, (_, index) => `  - a${index}.ts: unused`);
    const both = turnReport({ base: BASE, verdicts: [tidy, code], judged: { ...NOTHING, mine: [{ verdict: tidy, added: many }, { verdict: code, added: ["  - a.vue: x.y"] }] } });
    assert.equal(both.code, 1);
    const lines = both.out.filter((line) => line.startsWith("✗"));
    assert.equal(lines.length, LINES_PER_CHECK + 2);
    assert.equal(lines[0], "✗ dead-code: a0.ts: unused");
    assert.equal(lines.at(-1), "✗ i18n-keys: a.vue: x.y");
    // A tidy finding can stand with a reason; no trailer excuses a tree that does not work.
    assert.match(both.out.at(-1), /`Allow: <check>/u);
    const alone = turnReport({ base: BASE, verdicts: [code], judged: { ...NOTHING, mine: [{ verdict: code, added: ["  - a.vue: x.y"] }] } });
    assert.doesNotMatch(alone.out.join("\n"), /Allow:/u);
});

// THE POINT OF THE CHECK. Many conversations run at once; a failure main already carries, charged to each of them,
// sends every one of them after the same breakage.
test("what main already fails, a trailer declared, nobody could measure or no base answered for is said, never charged", () => {
    const failing = verdict("dead-code", "tidy");
    for (const [what, judged, verdicts = [failing]] of [
        ["main's own", { ...NOTHING, theirs: [{ verdict: failing, added: [], unsure: [] }] }],
        ["declared", { ...NOTHING, excused: [{ verdict: failing, added: ["  - a.ts:1"], unsure: [], reasons: ["a fixture spells it"] }] }],
        ["unmeasured at the base", { ...NOTHING, unsure: [{ verdict: failing, added: [], unsure: ["  - a.vue:3"] }] }],
        ["unmeasured here", NOTHING, [verdict("dead-code", "tidy", { measured: false })]],
        ["stopped for time", NOTHING, [verdict("dead-code", "tidy", { measured: false, late: true })]],
        ["no base", undefined],
    ]) {
        const { out, notes, code } = turnReport({ base: BASE, verdicts, judged });
        assert.deepEqual([code, out], [0, []], what);
        assert.match(notes.join("\n"), /dead-code/u, what);
    }
});

// 2026-12-23: 18 of 282 turn checks ran out the sandbox's three minutes and said nothing at all, the findings of the rules
// that had long answered included.
test("whole-tree checks or a base that never answer cost their own findings alone, not what a rule says was added", async () => {
    const entries = `{ id: "smell", gate: "tidy", scoped: true }, { id: "graph", gate: "tidy" }`;
    const smell = JSON.stringify([verdict("smell", "tidy", { added: ["  - new.bad: smells"] })]);
    const graph = JSON.stringify([verdict("graph", "tidy", { stdout: "  - a.ts: unused\n" })]);
    const answering = (whole) => `process.stdout.write(process.argv[process.argv.indexOf("--only") + 1] === "smell" ? ${JSON.stringify(smell)} : ${JSON.stringify(whole)});\n`;
    for (const [atBase, now] of [
        [`process.stdout.write("no answer here");\n`, answering(graph)],
        [answering("cut off"), answering("cut off")],
    ]) {
        const { root, write, commit, checks } = repo();
        checks(entries, atBase);
        const base = commit("base");
        checks(entries, now);
        write("new.bad", "x\n");
        const { code, out, err } = await heard((io) => run(root, ["--base", base], io));
        assert.equal(code, 1);
        assert.match(out, /^✗ smell: new\.bad: smells$/mu);
        assert.doesNotMatch(out, /✗ graph/u);
        assert.match(err, /graph/u);
    }
});

test("the base is where HEAD left the main line, or the commit --base names, and nothing when neither answers", async () => {
    const { root, git, write, commit } = repo();
    const cut = commit("base");
    git("checkout", "-q", "-b", "agent/x");
    write("a.txt", "b\n");
    commit("the agent's own commit");
    assert.equal(baseOf(root, undefined), cut);
    assert.equal(baseOf(root, "HEAD"), git("rev-parse", "HEAD"));
    assert.equal(baseOf(root, ""), undefined);
    // A run that cannot judge is no finding.
    const { code, out } = await heard((io) => run(root, ["--base", "no-such-rev"], io));
    assert.deepEqual([code, out], [0, ""]);
    const other = repo("trunk");
    other.commit("only commit");
    assert.equal(baseOf(other.root, undefined), undefined);
});

test("the checks a base knew are read from its own manifest, and a base without one answers nothing", async () => {
    const { root, commit, checks } = repo();
    const bare = commit("no manifest yet");
    checks(`{ id: "layout" }, { id: "paths" }`, "");
    assert.deepEqual([...(await checksAt(root, commit("a manifest")))], ["layout", "paths"]);
    assert.equal(await checksAt(root, bare), undefined);
});

// A file the turn created is untracked until the work is committed, and most checks list their files with git.
test("the checks' index lists a file nobody has added yet, leaves out what is ignored, and leaves the checkout's own alone", () => {
    const { root, git, write, commit } = repo();
    write(".gitignore", "ignored.txt\n");
    commit("base");
    write("src/new.ts", "export {};\n");
    write("ignored.txt", "x\n");
    const env = { ...process.env, GIT_INDEX_FILE: indexWithNewFiles(root, mkdtempSync(join(ownTmp, "index-"))) };
    assert.equal(execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", env }), ".gitignore\nsrc/new.ts\n");
    assert.equal(git("ls-files"), ".gitignore");
});

// A moved file keeps its findings: git pairs the new path with the old one, through the index that lists new files too.
test("the files the change moved are paired with where the base had them, committed or not", () => {
    const { root, git, write, commit } = repo();
    write("a.txt", "one\ntwo\nthree\nfour\n");
    write("b.txt", "five\nsix\nseven\neight\n");
    const cut = commit("base");
    mkdirSync(join(root, "sub"));
    git("mv", "b.txt", "sub/b.txt");
    commit("moved");
    // Moved without `git mv`: a deletion and an untracked file to git until the index lists the new one.
    execFileSync("mv", [join(root, "a.txt"), join(root, "sub/a.txt")]);
    const env = { ...process.env, GIT_INDEX_FILE: indexWithNewFiles(root, mkdtempSync(join(ownTmp, "index-"))) };
    assert.deepEqual([...movedSince(root, cut, env).renames].toSorted(), [["sub/a.txt", "a.txt"], ["sub/b.txt", "b.txt"]]);
});

// What the change did not touch is read as the base had it, so a missed edit excuses the finding it adds. One second for the
// file, the index and the edit, as a fast writer leaves them; `trustctime` is what no test can set back.
test("an edit of the same size, made in the second the index was written, is one the change made", () => {
    const { root, git, write, commit } = repo();
    git("config", "core.trustctime", "false");
    const second = 1_700_000_000;
    write("a.txt", "one\n");
    utimesSync(join(root, "a.txt"), second, second);
    const cut = commit("base");
    write("a.txt", "two\n");
    write("new.txt", "new\n");
    for (const path of ["a.txt", ".git/index"]) {
        utimesSync(join(root, path), second, second);
    }
    const env = { ...process.env, GIT_INDEX_FILE: indexWithNewFiles(root, mkdtempSync(join(ownTmp, "index-"))) };
    assert.deepEqual(movedSince(root, cut, env).touched, ["a.txt"]);
});

// Exit 1 says "this change added findings"; a run that fell over says nothing about the change.
test("a run that fails for a fault of its own says so and exits 0, never as a finding", async () => {
    const { root, git, write, commit } = repo();
    commit("base");
    git("checkout", "-q", "-b", "agent/x");
    write("a.txt", "b\n");
    try {
        // The checks' scratch directory cannot be made.
        process.env.TMPDIR = join(root, "no-such-dir");
        const { code, out, err } = await heard((io) => runGuarded(root, [], io));
        assert.deepEqual([code, out], [0, ""]);
        assert.match(err, /ENOENT/u);
    } finally {
        process.env.TMPDIR = ownTmp;
    }
});

// The stand-in finds a `.bad` file, as printed `  - <path>:1 smell`.
test("moving a file that already has a finding is not adding one, and a new one is", async () => {
    const { root, git, write, commit, checks } = repo();
    checks(
        `{ id: "smell", gate: "tidy" }`,
        `import { spawnSync } from "node:child_process";
const files = spawnSync("git", ["ls-files"], { encoding: "utf8" }).stdout.split("\\n").filter((file) => file.endsWith(".bad"));
process.stdout.write(JSON.stringify([{ id: "smell", gate: "tidy", measured: true, ok: files.length === 0, stdout: files.map((file) => "  - " + file + ":1 smell").join("\\n"), stderr: "" }]));\n`,
    );
    write("a.bad", "one\ntwo\nthree\nfour\n");
    commit("main already has a finding");
    git("checkout", "-q", "-b", "agent/x");
    mkdirSync(join(root, "sub"));
    git("mv", "a.bad", "sub/a.bad");
    assert.deepEqual((({ code, out }) => [code, out])(await heard((io) => run(root, [], io))), [0, ""]);
    write("new.bad", "x\n");
    const { code, out } = await heard((io) => run(root, [], io));
    assert.equal(code, 1);
    assert.match(out, /^✗ smell: new\.bad:1 smell\n/u);
    assert.doesNotMatch(out, /sub\/a\.bad/u);
});

test("a change asks the rules about its files, and the whole-tree checks that read one of its paths or declare none", () => {
    const manifest = [{ id: "rule", scoped: true }, { id: "graph", reads: /\.ts$/u }, { id: "always" }];
    const large = Array.from({ length: SCOPED_FILES_MAX + 1 }, (_, at) => `f${at}.md`);
    for (const [changed, paths, whole] of [
        [["README.md"], ["README.md"], ["always"]],
        // A deleted path moves what a whole-tree check reads, and no rule can read it.
        [["gone/old.ts", "src/View.vue"], ["src/View.vue"], ["graph", "always"]],
        // The checks' own code, and what decides which files the tree holds, reach every check.
        [["_tools/checks/lib/repo.mjs"], ["_tools/checks/lib/repo.mjs"], ["graph", "always"]],
        [["sub/.gitignore"], ["sub/.gitignore"], ["graph", "always"]],
        [undefined, undefined, ["graph", "always"]],
        [large, undefined, ["always"]],
    ]) {
        const asked = checksFor(manifest, changed, (path) => !path.startsWith("gone/"));
        assert.deepEqual([asked.rules, asked.paths, asked.whole], [["rule"], paths, whole]);
        assert.deepEqual(asked.skipped, whole.includes("graph") ? [] : ["graph"]);
    }
});

test("a turn's end hands the runner the changed files and the checks they can move, and --all the whole tree", async () => {
    const { root, write, commit, checks } = repo();
    checks(
        `{ id: "smell", gate: "tidy", scoped: true }, { id: "graph", gate: "tidy", reads: /\\.ts$/u }`,
        `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(join(root, "asked.log"))}, process.argv.slice(2).join(" ") + "\\n");
process.stdout.write("[]");\n`,
    );
    write(".gitignore", "asked.log\n");
    const base = commit("checks");
    write("new.bad", "x\n");
    await heard(async (io) => [await run(root, [], io), await run(root, ["--all"], io)]);
    const [scoped, all] = readFileSync(join(root, "asked.log"), "utf8").trim().split("\n");
    assert.match(scoped, new RegExp(`--only smell --base ${base} --paths new\\.bad$`, "u"));
    assert.doesNotMatch(all, /--only|--paths/u);
});

// A repository on a base commit whose `graph` check fails as it did at the commit before, where it was asked: what a run
// there says, and in which order the tree and the base were asked. With `waitForBase` the tree's own answer waits for the
// base to have been asked, which one after the other would never come.
const askedOrder = async (entry, waitForBase) => {
    const { root, write, commit, checks } = repo();
    const asked = join(root, "asked.log");
    checks(
        entry,
        `import { appendFileSync, readFileSync, watch } from "node:fs";
const at = !process.argv.includes("graph") ? "rules" : process.cwd() === ${JSON.stringify(root)} ? "tree" : "base";
appendFileSync(${JSON.stringify(asked)}, at + " asked\\n");
if (at === "tree" && process.env.WAIT_FOR_BASE === "1") {
    const changed = watch(${JSON.stringify(asked)});
    await new Promise((resolve) => {
        const seen = () => readFileSync(${JSON.stringify(asked)}, "utf8").includes("base asked") && resolve();
        changed.on("change", seen);
        AbortSignal.timeout(20_000).addEventListener("abort", resolve);
        seen();
    });
    changed.close();
}
appendFileSync(${JSON.stringify(asked)}, at + " answered\\n");
process.stdout.write(JSON.stringify([{ id: "graph", gate: "tidy", ok: process.env.GRAPH_PASSES === "1", measured: true, stdout: "  - a.ts: unused\\n", stderr: "" }]));\n`,
    );
    write(".gitignore", "asked.log\nnode_modules\n");
    write("node_modules/.keep", "");
    const first = commit("checks");
    write("a.ts", "export const a = 1;\n");
    assert.equal((await heard((io) => run(root, ["--base", first], io))).code, 0);
    const second = commit("next");
    write("b.ts", "export const b = 1;\n");
    const again = async (env = {}) => {
        rmSync(asked);
        Object.assign(process.env, env);
        try {
            const { code, err } = await heard((io) => run(root, ["--base", second], io));
            return { code, err, said: readFileSync(asked, "utf8").trim().split("\n").filter((line) => !line.startsWith("rules")) };
        } finally {
            Object.keys(env).forEach((name) => delete process.env[name]);
        }
    };
    return { again, opening: waitForBase ? { WAIT_FOR_BASE: "1" } : {} };
};

// 2026-12-25: main fails a check of its own most of the time, so nearly every run asked the base after the tree.
test("a check main failed last is asked of the base while the tree's is still running", async () => {
    const { again, opening } = await askedOrder(`{ id: "graph", gate: "tidy" }`, true);
    const { code, err, said } = await again(opening);
    assert.equal(code, 0);
    assert.match(err, /graph: already failing/u);
    assert.equal(said.filter((line) => line === "base asked").length, 1);
    assert.ok(said.indexOf("base asked") < said.indexOf("tree answered"), said.join(", "));
});

// 2026-12-29: the slow one is a knip of 1.5 GB, and two at once swapped the machine.
test("a slow check is asked of the base after the tree, once, and never for a tree that passed it", async () => {
    const { again } = await askedOrder(`{ id: "graph", gate: "tidy", slow: true }`, false);
    assert.deepEqual((await again({ GRAPH_PASSES: "1" })).said, ["tree asked", "tree answered"]);
    const { code, err, said } = await again();
    assert.equal(code, 0);
    assert.match(err, /graph: already failing/u);
    assert.deepEqual(said, ["tree asked", "tree answered", "base asked", "base answered"]);
    assert.deepEqual((await again()).said, ["tree asked", "tree answered"], "the base's answer is kept");
});
