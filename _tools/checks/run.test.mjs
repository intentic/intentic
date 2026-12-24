// Pins how the runner reads its command line and its clock (run.mjs): over a checkout of the test's own, with this
// repository's runner and checks of the test's.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";

const here = import.meta.dirname;
const root = mkdtempSync(join(tmpdir(), "checks-run-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

mkdirSync(join(root, "_tools/checks"), { recursive: true });
copyFileSync(join(here, "run.mjs"), join(root, "_tools/checks/run.mjs"));
copyFileSync(join(here, "ci-gates.mjs"), join(root, "_tools/checks/ci-gates.mjs"));
symlinkSync(join(here, "lib"), join(root, "_tools/checks/lib"));
symlinkSync(join(here, "../constants"), join(root, "_tools/constants"));
writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: []\n");
const check = (id, source) => {
    writeFileSync(join(root, `_tools/checks/${id}.mjs`), source);
    return { id, file: `${id}.mjs`, needs: "checkout", gate: "code", about: id };
};
const pidFile = join(root, "slow.pid");
const leftPid = join(root, "left.pid");
const CHECKS = [
    check(
        "tracked",
        `import { execFileSync } from "node:child_process";\nconsole.log(execFileSync("git", ["ls-files", "*.txt"], { encoding: "utf8" }).trim().split("\\n").join(" "));\n`,
    ),
    check(
        "slow",
        `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => undefined, 120_000);\n`,
    ),
    // Its own child leaves its group and holds its output open.
    check(
        "leaves-child",
        `import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst child = spawn("sleep", ["60"], { detached: true, stdio: "inherit" });\nwriteFileSync(${JSON.stringify(leftPid)}, String(child.pid));\nsetTimeout(() => undefined, 120_000);\n`,
    ),
];
writeFileSync(join(root, "_tools/checks/manifest.mjs"), `export const CHECKS = ${JSON.stringify(CHECKS)};\n`);
writeFileSync(join(root, "old.txt"), "old\n");
for (const args of [
    ["init", "-q"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "checks"],
]) {
    execFileSync("git", args, { cwd: root });
}
writeFileSync(join(root, "new.txt"), "new\n");

const { GIT_INDEX_FILE: _index, ...env } = process.env;
// A queue of its own: the checkouts' shared slots may be held for minutes on a busy machine.
const running =
    (...flags) =>
    (...args) =>
        spawnSync(process.execPath, [...flags, join(root, "_tools/checks/run.mjs"), ...args], {
            cwd: root,
            encoding: "utf8",
            timeout: 20_000,
            env: { ...env, INTENTIC_QUEUE_DIR: join(root, ".git/queue") },
        });
const run = running();
// Whether a process still runs. A killed one whose parent died too stays a zombie wherever PID 1 reaps nothing (a CI
// job's container), and a signal still reaches a zombie, so its state is read where /proc has it.
const alive = (pid) => {
    try {
        process.kill(pid, 0);
    } catch (error) {
        if (error.code === "ESRCH") {
            return false;
        }
        throw error;
    }
    try {
        return !/^State:\s+[ZX]/mu.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch (error) {
        // No /proc on this platform leaves the signal's answer; an entry gone or going since means it ended.
        return !existsSync("/proc/self/status") || !["ENOENT", "ESRCH"].includes(error.code);
    }
};
// SIGKILL is delivered, not awaited: the runner may answer a moment before the kernel has ended the process.
const ends = async (pid) => {
    const until = Date.now() + 2000;
    while (alive(pid) && Date.now() < until) {
        await setTimeout(20);
    }
    return !alive(pid);
};

test("--help says the options and runs nothing, and an option it does not know is refused rather than run past", () => {
    const help = run("--help");
    assert.deepEqual({ code: help.status, says: help.stdout.split("\n")[0].includes("run.mjs [options]") }, { code: 0, says: true });
    const typo = run("--olny", "tracked");
    assert.equal(typo.status, 2);
    assert.match(typo.stderr, /no such option --olny tracked/u);
    assert.equal(typo.stdout, "");
    // What verify and the turn check ask by (check-snapshot.mjs): refused, they judge nothing and pass.
    assert.equal(JSON.parse(run("--tidy=warn", "--json", "--only", "tracked", "--base", "HEAD", "--within", "15").stdout)[0].ok, true);
});

test("a run by hand reads a file git does not track yet and says so; --json reads the tree as its caller set it", () => {
    const byHand = run("--only", "tracked");
    assert.match(byHand.stdout, /new\.txt old\.txt/u);
    assert.match(byHand.stdout, /1 passed, with 1 file\(s\) git does not track yet/u);
    assert.equal(JSON.parse(run("--only", "tracked", "--json").stdout)[0].stdout, "old.txt\n");
    assert.equal(execFileSync("git", ["ls-files", "new.txt"], { cwd: root, encoding: "utf8" }), "");
});

test("--within stops the check still running, process and all, and keeps what the others found", async () => {
    const verdicts = JSON.parse(run("--only", "tracked,slow", "--json", "--within", "3").stdout);
    assert.deepEqual(
        verdicts.map(({ id, ok, measured, late }) => ({ id, ok, measured, late })),
        [
            { id: "tracked", ok: true, measured: true, late: undefined },
            { id: "slow", ok: false, measured: false, late: true },
        ],
    );
    assert.equal(await ends(Number(readFileSync(pidFile, "utf8"))), true, "the stopped check still runs");
    assert.deepEqual(
        JSON.parse(run("--only", "tracked,slow", "--json", "--within", "0").stdout).map(({ late }) => late),
        [true, true],
    );
});

test("--within counts from the process's own start, so a runner slow to load does not answer late", () => {
    const preload = join(root, "slow-start.mjs");
    writeFileSync(preload, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);\n");
    const verdicts = JSON.parse(running("--import", preload)("--only", "tracked", "--json", "--within", "2").stdout);
    assert.deepEqual(
        verdicts.map(({ id, late }) => ({ id, late })),
        [{ id: "tracked", late: true }],
    );
});

test("a stopped check whose own child lives on in another session does not hold the answer back", () => {
    const answer = run("--only", "leaves-child", "--json", "--within", "3");
    const child = Number(readFileSync(leftPid, "utf8"));
    try {
        assert.deepEqual(
            { stopped: answer.error?.code, late: JSON.parse(answer.stdout || "[]").map(({ late }) => late) },
            { stopped: undefined, late: [true] },
        );
        assert.equal(alive(child), true);
    } finally {
        process.kill(child, "SIGKILL");
    }
});
