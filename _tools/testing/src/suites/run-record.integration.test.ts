import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { caseKey, keepRun, keptRuns, resultsOf, type RunRecord, treeState } from "./run-record.ts";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repo = (): string => {
    const root = mkdtempSync(join(tmpdir(), "run-record-"));
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    mkdirSync(join(root, "pkg/src"), { recursive: true });
    for (const name of ["kept", "edited", "removed"]) {
        writeFileSync(join(root, `pkg/src/${name}.ts`), `${name}\n`);
    }
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "one");
    return root;
};

test("a run is kept with the commit its work started from and every file that differs from it", () => {
    const root = repo();
    const main = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "--quiet", "-b", "work");
    writeFileSync(join(root, "pkg/src/edited.ts"), "changed\n");
    git(root, "commit", "--quiet", "-am", "on the branch");
    // A second one, or the commit before HEAD would be the one the work started from.
    git(root, "commit", "--quiet", "--allow-empty", "-m", "and another");
    writeFileSync(join(root, "pkg/src/new file.ts"), "new\n");
    rmSync(join(root, "pkg/src/removed.ts"));
    expect(treeState(join(root, "pkg"))).toMatchObject({
        dir: "pkg",
        base: main,
        changed: { "pkg/src/edited.ts": "5ea2ed416fbd", "pkg/src/new file.ts": "3e757656cf36", "pkg/src/removed.ts": "" },
    });
});

test("a tree sent from another machine is read against the commit it was sent on top of", () => {
    const root = repo();
    const sentFrom = git(root, "rev-parse", "HEAD");
    writeFileSync(join(root, "pkg/src/edited.ts"), "changed\n");
    git(root, "commit", "--quiet", "-am", "offload off-1");
    expect(treeState(join(root, "pkg"), true)).toMatchObject({ base: sentFrom, changed: { "pkg/src/edited.ts": "5ea2ed416fbd" } });
});

test("a folder outside any repository has no state to keep", () => {
    expect(treeState(mkdtempSync(join(tmpdir(), "run-record-none-")))).toBeUndefined();
});

test("a report's cases are kept by file, a case that failed once in it as failed", () => {
    const xml = [
        '<testcase name="adds" classname="sum" file="src/a.test.ts" time="0.25" />',
        '<testcase name="each" file="src/a.test.ts" time="0.5" />',
        '<testcase name="each" file="src/a.test.ts" time="0.25"><failure type="AssertionError" /></testcase>',
        '<testcase name="later" file="src/b.test.ts" time="0"><skipped /></testcase>',
    ].join("\n");
    expect(resultsOf(xml)).toEqual({
        "src/a.test.ts": { ms: 1000, passed: caseKey("sum > adds"), failed: ["each"] },
        "src/b.test.ts": { ms: 0, passed: "", failed: [] },
    });
});

test("kept runs read back oldest first, from the time asked for, past a line cut short", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "run-record-kept-")), "test-results");
    const at = (hour: number, minute = 0): number => Date.UTC(2026, 11, 31, hour, minute);
    const run = (when: number): RunRecord => ({ v: 1, at: when, repo: "r", dir: "pkg", base: "0", changed: {}, files: {} });
    expect(keptRuns(dir, 0)).toEqual([]);
    for (const when of [at(9), at(7), at(8, 10), at(8, 40)]) {
        keepRun({ dir }, run(when));
    }
    writeFileSync(join(dir, "2026-12-31T10.jsonl"), '{"v":1,"at":');
    expect(keptRuns(dir, at(8, 30)).map((kept) => kept.at)).toEqual([at(8, 40), at(9)]);
});

test("a run on another machine is written to the one file its sender reads back", () => {
    const file = join(mkdtempSync(join(tmpdir(), "run-record-sent-")), "sent", "record.jsonl");
    const run: RunRecord = { v: 1, at: 1, repo: "r", dir: "pkg", base: "0", changed: {}, files: {} };
    keepRun({ file }, run);
    keepRun({ file }, { ...run, at: 2 });
    expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(run)}\n${JSON.stringify({ ...run, at: 2 })}\n`);
});
