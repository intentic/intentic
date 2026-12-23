// Pins what fetch-base.sh leaves a depth-1 checkout with: the whole range back to the base, and not the whole history.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const SCRIPT = join(import.meta.dirname, "fetch-base.sh");
const scratch = mkdtempSync(join(tmpdir(), "fetch-base-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const git = (cwd, ...args) => {
    const ran = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", ...args], {
        cwd,
        encoding: "utf8",
    });
    assert.equal(ran.status, 0, `git ${args.join(" ")}: ${ran.stderr}`);
    return ran.stdout.trim();
};

// 700 commits, written by fast-import: a commit each would take a minute.
const origin = join(scratch, "origin");
git(scratch, "init", "--quiet", "--bare", "--initial-branch=main", origin);
const stream = Array.from(
    { length: 700 },
    (_, index) =>
        `commit refs/heads/main\ncommitter t <t@example.com> ${1_700_000_000 + index} +0000\ndata 1\nc\nM 100644 inline f\ndata ${String(index).length}\n${index}\n`,
).join("");
assert.equal(spawnSync("git", ["fast-import", "--quiet"], { cwd: origin, input: stream }).status, 0);
// GitHub serves any commit by its sha; a plain repository has to be told to.
git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");

let clones = 0;
const checkout = () => {
    const clone = join(scratch, `clone-${clones++}`);
    git(scratch, "clone", "--quiet", "--depth=1", `file://${origin}`, clone);
    return clone;
};
const fetchBase = (cwd, ...args) => {
    const ran = spawnSync("bash", [SCRIPT, ...args], { cwd, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout;
};
const shallow = (cwd) => git(cwd, "rev-parse", "--is-shallow-repository") === "true";
const held = (cwd) => Number(git(cwd, "rev-list", "--count", "HEAD"));

test("a base a few commits back is reached without the rest of the history", () => {
    const clone = checkout();
    const base = git(origin, "rev-parse", "main~10");
    fetchBase(clone, base);
    assert.equal(git(clone, "merge-base", base, "HEAD"), base);
    assert.equal(git(clone, "rev-list", "--count", `${base}..HEAD`), "10");
    // 50 back from HEAD, and 50 back from the base.
    assert.equal(held(clone), 60);
    assert.match(fetchBase(clone, base), /already here/);
});

test("a base further back is fetched deeper, and past 500 commits the whole history is", () => {
    const deeper = checkout();
    const base = git(origin, "rev-parse", "main~200");
    fetchBase(deeper, base);
    assert.equal(git(deeper, "rev-list", "--count", `${base}..HEAD`), "200");
    assert.ok(shallow(deeper));

    const whole = checkout();
    const far = git(origin, "rev-parse", "main~650");
    fetchBase(whole, far);
    assert.equal(git(whole, "rev-list", "--count", `${far}..HEAD`), "650");
    assert.ok(!shallow(whole));
});

test("with no base, or one origin does not have, main and HEAD's parent are there to fall back to", () => {
    for (const args of [[], [""], ["0".repeat(40)], ["deadbeef".repeat(5)]]) {
        const clone = checkout();
        fetchBase(clone, ...args);
        assert.equal(git(clone, "rev-parse", "origin/main"), git(origin, "rev-parse", "main"));
        assert.equal(git(clone, "rev-parse", "HEAD^"), git(origin, "rev-parse", "main^"));
        assert.ok(shallow(clone));
    }
});

test("a branch that left main is joined to it where it left", () => {
    const left = git(origin, "rev-parse", "main~20");
    const tree = git(origin, "rev-parse", "main~20^{tree}");
    const tip = git(origin, "commit-tree", tree, "-p", left, "-m", "branch");
    git(origin, "update-ref", "refs/heads/feature", tip);
    const clone = join(scratch, "feature");
    git(scratch, "clone", "--quiet", "--depth=1", "--branch=feature", `file://${origin}`, clone);
    fetchBase(clone, git(origin, "rev-parse", "main"));
    assert.equal(git(clone, "merge-base", git(origin, "rev-parse", "main"), "HEAD"), left);
});

test("a pull request is measured from the main it was merged into, not from where its branch was cut", () => {
    const cut = git(origin, "rev-parse", "main~20");
    const main = git(origin, "rev-parse", "main");
    const tip = git(origin, "commit-tree", `${cut}^{tree}`, "-p", cut, "-m", "bump");
    const merge = git(origin, "commit-tree", "main^{tree}", "-p", main, "-p", tip, "-m", "Merge the bump into main");
    git(origin, "update-ref", "refs/pull/80/merge", merge);
    // As the runner has it: the merge at depth 1, and an origin/main an earlier job left behind.
    const clone = checkout();
    git(clone, "fetch", "--quiet", "--depth=1", "origin", merge, cut);
    git(clone, "checkout", "--quiet", "--detach", merge);
    git(clone, "update-ref", "refs/remotes/origin/main", cut);

    for (const said of [/fetched 50 commits back/, /already here/]) {
        assert.match(fetchBase(clone, "--merged-into"), said);
        assert.equal(git(clone, "rev-parse", "HEAD^1"), main);
        assert.equal(git(clone, "merge-base", "origin/main", "HEAD"), main);
        assert.equal(git(clone, "rev-list", "HEAD^1..HEAD").split("\n").length, 2);
    }
});
