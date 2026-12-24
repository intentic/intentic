// Pins how a change's findings are read: oxlint's lines, one finding each with the file it names, the range's `Allow:`
// trailers and which checks they answer for, what an edit added to a rule with a backlog (_tools/oxlint/added.mjs), and
// git's own error when a range cannot be listed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowedInRange } from "../../checks/lib/allow.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { introduced } from "../../oxlint/added.mjs";
import { changesSince } from "../lib/git.mjs";
import { lintFindings, sortJudged } from "./measure-change.mjs";

const repo = () => {
    const root = mkdtempSync(join(tmpdir(), "measure-change-"));
    const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const commit = (message) => {
        run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message);
        return run("rev-parse", "HEAD");
    };
    run("init", "-q");
    return { root, commit };
};

test("a base git can answer lists every changed path, untracked included", () => {
    const { root, commit } = repo();
    const head = commit("base");
    try {
        writeFileSync(join(root, "new.md"), "x\n");
        assert.deepEqual(changesSince(root, head), { paths: ["new.md"] });
        assert.match(changesSince(root, "no-such-rev").error, /no-such-rev/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("oxlint's unix lines become findings, each naming its file, a file it could not parse included, and its summary is not one", () => {
    const output = `_site/site/src/Footer.astro:3:1: Duplicate import of \`x\`. [Error/import(no-duplicates)]
_tools/a.ts:12:21: Prefer \`.at()\` over \`[index]\`. [Error/unicorn(prefer-at)]
_tools/b.ts:1:11: Unexpected token [Error]

3 problems`;
    const lines = output.split("\n");
    assert.deepEqual(lintFindings(output), ["_site/site/src/Footer.astro", "_tools/a.ts", "_tools/b.ts"].map((path, at) => ({ text: lines[at], path })));
});

// The turn check judges `code` checks by what a change added too (verify-turn.mjs), so the one place the two gates
// differ has to hold: a trailer is a reason a tidy finding stands, never a licence for a tree that does not work.
test("an Allow: trailer in the range excuses what a change adds to its tidy check, and never what it adds to a code check", () => {
    const { root, commit } = repo();
    try {
        const base = commit("feat: before\n\nAllow: paths — before the range");
        commit("feat: grow\n\nAllow: layout — one module\nAllow: i18n-keys — later");
        assert.deepEqual([...allowedInRange(root, "no-such-rev")], []);
        const judged = (id, gate, added, unsure = []) => ({ verdict: { id, gate }, added, unsure });
        const sorted = sortJudged(root, base, [
            judged("layout", "tidy", ["  - a/: 31 files"]),
            judged("paths", "tidy", ["  - b.ts:1"]),
            judged("i18n-keys", "code", ["  - a.vue: x.y"]),
            judged("dead-code", "tidy", [], ["  - b.ts:1"]),
            judged("i18n-literals", "tidy", []),
        ]);
        assert.deepEqual(
            Object.fromEntries(Object.entries(sorted).map(([share, group]) => [share, group.map(({ verdict }) => verdict.id)])),
            { mine: ["paths", "i18n-keys"], excused: ["layout"], unsure: ["dead-code"], theirs: ["i18n-literals"] },
        );
        assert.deepEqual(sorted.excused[0].reasons, ["one module"]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a backlog rule counts only what the change added: a new shape, or a measured value that grew", () => {
    const d = (code, message) => ({ code, message });
    const before = [
        d("anti-slop(no-chained-type-assertions)", "chain at `a`"),
        d("eslint(max-depth)", "Blocks are nested too deeply (5)."),
    ];
    const after = [
        d("anti-slop(no-chained-type-assertions)", "chain at `a`"),
        d("anti-slop(no-chained-type-assertions)", "chain at `a`"),
        d("eslint(max-depth)", "Blocks are nested too deeply (6)."),
    ];
    assert.deepEqual(introduced(after, before), [after[1], after[2]]);
    assert.deepEqual(introduced(before, before), []);
});

test("the plugin tier ignores exactly what the root config ignores, since extends does not carry the list", () => {
    const root = repoRoot(import.meta.url);
    const ignored = (config) => {
        const block = /\n {4}"ignorePatterns": \[\n([\s\S]*?)\n {4}\]/.exec(readFileSync(join(root, config), "utf8"))?.[1] ?? "";
        return [...block.matchAll(/^\s*"([^"]+)",?\s*$/gm)].map((match) => match[1]);
    };
    assert.ok(ignored(".oxlintrc.json").length > 0);
    assert.deepEqual(ignored(".oxlintrc.plugins.json"), ignored(".oxlintrc.json"));
});

test("a plugin finding that names its symbol counts once per file: another use of a name already there is not a new name", () => {
    const named = (line) => ({ code: "anti-slop(no-shape-in-symbol-names)", message: `Rename symbol "STATE_SHAPES" for its domain role (${line})` });
    const fresh = { code: "anti-slop(no-shape-in-symbol-names)", message: `Rename symbol "shapeOf" for its domain role` };
    assert.deepEqual(introduced([named(1), named(2), fresh], [named(1)]), [fresh]);
});
