import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const SCRIPTS = join(import.meta.dirname, "..");
const ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GITHUB_TOKEN: "",
    RELEASE_KEEP_RETRY_SECONDS: "0",
};

// GitHub's rule as a hook: a pushed commit's workflow files must each be at some branch's tip in that same version.
const RULE = `#!/usr/bin/env bash
while read -r _ new ref; do
    while read -r _ _ blob path; do
        held=no
        for branch in $(git for-each-ref --format='%(refname)' refs/heads); do
            [ "$(git rev-parse -q --verify "$branch:$path")" = "$blob" ] && held=yes
        done
        [ "$held" = yes ] || { echo "refusing to allow a GitHub App to create or update workflow \\\`$path\\\` without \\\`workflows\\\` permission"; exit 1; }
    done < <(git ls-tree -r "$new" .github/workflows)
done
`;
const BROKEN = `#!/usr/bin/env bash
echo attempt >> "$GIT_DIR/attempts"
echo "internal server error"
exit 1
`;

const repository = (t, hook) => {
    const dir = mkdtempSync(join(tmpdir(), "release-keep-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const origin = join(dir, "origin.git");
    const clone = join(dir, "clone");
    const git = (...args) => execFileSync("git", args, { cwd: clone, encoding: "utf8", env: ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: ENV });
    execFileSync("git", ["clone", "-q", origin, clone], { env: ENV, stdio: "ignore" });
    git("checkout", "-q", "-B", "main");
    mkdirSync(join(clone, ".github/workflows"), { recursive: true });
    mkdirSync(join(clone, "_tools/scripts"), { recursive: true });
    for (const part of ["lib", "release"]) {
        cpSync(join(SCRIPTS, part), join(clone, "_tools/scripts", part), { recursive: true });
    }
    // Main's own pushes come from a person, whom the rule does not bind: the hook goes in after each.
    const workflow = (text) => {
        rmSync(join(origin, "hooks/pre-receive"), { force: true });
        writeFileSync(join(clone, ".github/workflows/mobile.yml"), text);
        git("add", "-A");
        git("commit", "-q", "-m", text);
        git("push", "-q", "origin", "HEAD:main");
        writeFileSync(join(origin, "hooks/pre-receive"), hook, { mode: 0o755 });
        return git("rev-parse", "HEAD");
    };
    const keep = (at = clone) => spawnSync("bash", ["_tools/scripts/release/release-keep.sh", "release/candidate"], { cwd: at, encoding: "utf8", env: ENV });
    const tag = (at = clone) => spawnSync("git", ["push", "origin", "HEAD:refs/tags/v1.2.0"], { cwd: at, encoding: "utf8", env: ENV });
    return { dir, origin, git, workflow, keep, tag };
};

test("a workflow changed on main during the build no longer refuses the release's tag", (t) => {
    const { git, workflow, keep, tag } = repository(t, RULE);
    const release = workflow("one");
    const kept = keep();
    assert.equal(kept.stdout, "kept\n", kept.stderr);
    workflow("two");
    git("checkout", "-q", release);
    assert.equal(tag().status, 0);
});

test("without the branch the same tag is refused, and so is a branch pushed that late", (t) => {
    const { git, workflow, keep, tag } = repository(t, RULE);
    const release = workflow("one");
    workflow("two");
    git("checkout", "-q", release);
    assert.match(tag().stderr, /refusing to allow/u);
    const late = keep();
    assert.equal(late.status, 0, late.stderr);
    assert.equal(late.stdout, "refused\n");
});

test("a checkout of one commit is enough, also when main has moved on", (t) => {
    const { dir, origin, git, workflow, keep, tag } = repository(t, RULE);
    workflow("one");
    const release = workflow("two");
    const shallow = join(dir, "shallow");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${origin}`, shallow], { env: ENV, stdio: "ignore" });
    writeFileSync(join(dir, "clone/other"), "");
    git("add", "-A");
    git("commit", "-q", "-m", "other");
    git("push", "-q", "origin", "HEAD:main");
    const kept = keep(shallow);
    assert.equal(kept.stdout, "kept\n", kept.stderr);
    assert.equal(git("ls-remote", "origin", "refs/heads/release/candidate").split("\t")[0], release);
    workflow("three");
    assert.equal(tag(shallow).status, 0);
    assert.equal(tag(shallow).status, 0, "a tag that is there already");
});

test("the next release moves the branch, also back from a commit that is not behind it", (t) => {
    const { git, workflow, keep } = repository(t, RULE);
    workflow("one");
    keep();
    git("commit", "-q", "--amend", "-m", "another history");
    git("push", "-q", "--force", "origin", "HEAD:main");
    assert.equal(keep().stdout, "kept\n");
    assert.equal(git("ls-remote", "origin", "refs/heads/release/candidate").split("\t")[0], git("rev-parse", "HEAD"));
});

test("any other failure is tried three times and then fails", (t) => {
    const { origin, workflow, keep } = repository(t, BROKEN);
    workflow("one");
    const failed = keep();
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, "");
    assert.equal(readFileSync(join(origin, "attempts"), "utf8"), "attempt\n".repeat(3));
});
