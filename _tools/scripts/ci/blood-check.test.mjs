import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const script = join(import.meta.dirname, "blood-check.sh");
function check(t, fail = "") {
    const cwd = mkdtempSync(join(tmpdir(), "blood-check-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    const stub = (path, body) => {
        mkdirSync(join(cwd, dirname(path)), { recursive: true });
        writeFileSync(join(cwd, path), `#!/usr/bin/env bash\nset -eu\n${body}`, { mode: 0o755 });
    };
    // Each side waits for the other to start. Either order of sequential execution would time out.
    stub(
        "_tools/blood/blood.sh",
        `
        [[ "$*" == test ]]
        touch testing
        while [[ ! -e building && $SECONDS -lt 4 ]]; do sleep .02; done
        [[ -e building ]]
        touch tested
        [[ "$FAIL" != *tests* ]]
    `,
    );
    stub(
        "_tools/scripts/build/build-ic.sh",
        `
        touch building
        while [[ ! -e testing && $SECONDS -lt 4 ]]; do sleep .02; done
        [[ -e testing ]]
        echo "ic $*" >> builds
        [[ "$FAIL" != *ic* ]]
    `,
    );
    stub("_tools/scripts/build/build-win-launcher.sh", 'echo "launcher $*" >> builds');
    stub("_tools/blood/build.sh", 'echo "$1 $2" >> builds\n[[ "$FAIL" != *"$2"* ]]');
    stub("_tools/scripts/build/build-remoted.sh", 'echo "remoted $*" >> builds\n[[ "$FAIL" != *remoted* ]]');
    const output = join(cwd, "output");
    writeFileSync(output, "");
    const result = spawnSync("bash", [script], {
        cwd,
        encoding: "utf8",
        timeout: 10000,
        env: { ...process.env, RUNNER_TEMP: cwd, FAIL: fail, GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, fail ? 1 : 0, result.stderr);
    assert.ok(existsSync(join(cwd, "tested")), "the Blood suite finished");
    return { builds: readFileSync(join(cwd, "builds"), "utf8").trim().split("\n"), output: readFileSync(output, "utf8"), error: result.stderr };
}

const builds = [
    "ic windows-x64",
    "launcher windows-x64",
    "windows-x64 _editor/desktop-app/explorer-menu",
    "windows-x64 _editor/desktop-app/terminals",
    "linux-x64 netd.main",
    "linux-x64 run_holder.main",
    "linux-x64 filesd.main",
    "remoted linux-x64 windows-x64",
];

test("all cross-builds run in order alongside the Blood suite", (t) => {
    const result = check(t);
    assert.deepEqual(result.builds, builds);
    assert.equal(result.output, "netd=true\n");
});

test("a failed suite still runs every build and enables the integration tests", (t) => {
    const result = check(t, "tests");
    assert.deepEqual(result.builds, builds);
    assert.equal(result.output, "netd=true\n");
    assert.match(result.error, /failed: tests/u);
});

test("a Windows failure stops that batch but leaves the netd lane enabled", (t) => {
    const result = check(t, "ic");
    assert.deepEqual(result.builds, [builds[0], ...builds.slice(-4)]);
    assert.equal(result.output, "netd=true\n");
    assert.match(result.error, /failed: windows/u);
});

for (const binary of ["netd.main", "run_holder.main", "filesd.main", "remoted"]) {
    test(`a failed ${binary} build blocks the lane and preserves the other failures`, (t) => {
        const result = check(t, `tests ic ${binary}`);
        assert.equal(result.output, "");
        assert.match(result.error, /failed: windows netd\/remoted tests/u);
    });
}
