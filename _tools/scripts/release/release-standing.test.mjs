import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newestReleaseTag, standing } from "./release-standing.mjs";

const HERE = import.meta.dirname;
const ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null",
};

// An `origin` with main at `commits` commits, and a clone of it checked out on main.
const repository = (t, commits) => {
    const dir = mkdtempSync(join(tmpdir(), "release-standing-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const origin = join(dir, "origin.git");
    const clone = join(dir, "clone");
    const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "clone", "-q", origin, clone);
    git(clone, "checkout", "-q", "-B", "main");
    const commit = (name) => {
        git(clone, "commit", "-q", "--allow-empty", "-m", name);
        git(clone, "push", "-q", "origin", "HEAD:main");
        return git(clone, "rev-parse", "HEAD");
    };
    return { origin, clone, commit, git: (...args) => git(clone, ...args), shas: Array.from({ length: commits }, (_, i) => commit(`c${String(i)}`)) };
};

test("the newest release is the highest version, not the last tag by name, and only a release's tag counts", (t) => {
    const { clone, git } = repository(t, 1);
    assert.equal(newestReleaseTag(clone), undefined);
    for (const tag of ["v1.9.0", "v1.10.0", "v1.10.0-rc.1", "stable", "vendor"]) {
        git("tag", tag);
    }
    assert.equal(newestReleaseTag(clone), "v1.10.0");
});

test("a commit main has moved past is still released, as long as it holds the newest release", (t) => {
    const { clone, git, shas } = repository(t, 3);
    git("tag", "v1.0.0", shas[0]);
    git("checkout", "-q", shas[1]);
    assert.equal(standing({ cwd: clone, version: "1.1.0" }).verdict, "cut");
    assert.equal(standing({ cwd: clone }).verdict, "cut");
});

test("a commit older than the newest release stands down, planned or cut", (t) => {
    const { clone, git, shas } = repository(t, 3);
    git("tag", "v1.0.0", shas[0]);
    git("tag", "v1.1.0", shas[2]);
    git("checkout", "-q", shas[1]);
    assert.match(standing({ cwd: clone, version: "1.1.0" }).why, /^v1\.1\.0 went out from /u);
    assert.equal(standing({ cwd: clone }).verdict, "stand-down");
});

test("a commit taken off main stands down", (t) => {
    const { clone, git, shas } = repository(t, 2);
    git("push", "-q", "--force", "origin", `${shas[0]}:refs/heads/main`);
    git("fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main");
    assert.match(standing({ cwd: clone, version: "1.0.0" }).why, /is not on main any more/u);
});

// release-cut.sh beside this repository's own release-standing.mjs, with every script it calls standing in for itself.
const cutter = (t, { fail = "" } = {}) => {
    const repo = repository(t, 2);
    const release = join(repo.clone, "_tools/scripts/release");
    mkdirSync(release, { recursive: true });
    mkdirSync(join(repo.clone, "_tools/scripts/lib"), { recursive: true });
    writeFileSync(join(repo.clone, "pnpm-workspace.yaml"), "packages: []\n");
    writeFileSync(join(repo.clone, "_tools/scripts/lib/repo-root.sh"), readFileSync(join(HERE, "../lib/repo-root.sh")));
    for (const name of ["release-cut.sh", "release-standing.mjs"]) {
        writeFileSync(join(release, name), readFileSync(join(HERE, name)));
    }
    const log = join(repo.clone, "log");
    const output = join(repo.clone, "output");
    // Each says its name and whether the tag is on the remote yet.
    const stand = (name) =>
        `echo "${name} $1 $(git ls-remote origin "refs/tags/v$1" | wc -l | tr -d ' ')" >> "${log}"\n[ "$FAIL" != ${name} ]\n`;
    for (const name of ["release-prepare", "publish-github", "release-images", "ship-stable"]) {
        writeFileSync(join(release, `${name}.sh`), stand(name));
    }
    writeFileSync(join(release, "post-release-discord.mjs"), "process.exit(1);\n");
    const cut = (version, failing = fail) => {
        writeFileSync(log, "");
        writeFileSync(output, "");
        const { status, stdout, stderr } = spawnSync("bash", [join(release, "release-cut.sh"), version], {
            cwd: repo.clone,
            encoding: "utf8",
            env: { ...ENV, GITHUB_OUTPUT: output, FAIL: failing },
        });
        const read = (path) => readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
        return { status, steps: read(log), output: read(output), said: `${stdout}${stderr}` };
    };
    return { ...repo, cut };
};

test("cuts in order: the tag after the checks and before anything published, main having moved on meanwhile", (t) => {
    const { git, shas, cut } = cutter(t);
    git("checkout", "-q", shas[0]);
    const { status, steps, output } = cut("1.0.0");
    assert.deepEqual(
        { status, steps, output },
        {
            status: 0,
            steps: ["release-prepare 1.0.0 0", "publish-github 1.0.0 1", "release-images 1.0.0 1", "ship-stable 1.0.0 1"],
            output: ["released=true"],
        },
    );
    assert.equal(git("ls-remote", "origin", "refs/tags/v1.0.0").split("\t")[0], shas[0]);
});

test("a candidate that fails its checks leaves no tag, and one that fails after it is finished by a second run", (t) => {
    const { git, cut } = cutter(t);
    const refused = cut("1.0.0", "release-prepare");
    assert.notEqual(refused.status, 0);
    assert.deepEqual([refused.steps, refused.output, git("ls-remote", "origin", "refs/tags/*")], [["release-prepare 1.0.0 0"], [], ""]);

    const halfway = cut("1.0.0", "release-images");
    assert.notEqual(halfway.status, 0);
    assert.deepEqual(halfway.output, []);
    const again = cut("1.0.0", "");
    assert.equal(again.status, 0, again.said);
    assert.deepEqual(again.steps, ["release-prepare 1.0.0 1", "publish-github 1.0.0 1", "release-images 1.0.0 1", "ship-stable 1.0.0 1"]);
    assert.deepEqual(again.output, ["released=true"]);
});

test("stands down when a newer release went out while this one was built, and says so", (t) => {
    const { git, shas, cut } = cutter(t);
    git("push", "-q", "origin", `${shas[1]}:refs/tags/v1.1.0`);
    git("checkout", "-q", shas[0]);
    const { status, steps, output, said } = cut("1.1.0");
    assert.deepEqual({ status, steps, output }, { status: 0, steps: [], output: ["released=false"] });
    assert.match(said, /::notice title=No release cut::v1\.1\.0 went out from/u);
});
