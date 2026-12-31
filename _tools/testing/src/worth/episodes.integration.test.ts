import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { caseKey, type RunRecord } from "../suites/run-record.ts";
import { readImports } from "./closure.ts";
import { commitDiff, type Ending, episodesOf, keepEpisodes, runOf } from "./episodes.ts";

let top = "";
let first = "";
let second = "";
const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: top, encoding: "utf8" }).trim();
const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), text);
};

beforeAll(() => {
    top = mkdtempSync(join(tmpdir(), "episodes-"));
    write("p/src/a.ts", "export const a = 1;\n");
    write("p/src/far.ts", "export const far = 1;\n");
    write("p/src/a.test.ts", `import { a } from "./a.js";\n`);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "one");
    first = git("rev-parse", "HEAD");
    write("p/src/a.ts", "export const a = 2;\n");
    git("commit", "-qam", "two");
    second = git("rev-parse", "HEAD");
});

let at = 0;
const run = (passes: boolean, changed: Record<string, string>, base = first, by = "one"): RunRecord => {
    at += 1;
    const files = { "src/a.test.ts": { ms: 1, passed: passes ? caseKey("adds") : "", failed: passes ? [] : ["adds"] } };
    return { v: 1, at, repo: "r", dir: "p", by, base, changed, files };
};
const endings = (...runs: readonly RunRecord[]): Ending[] =>
    episodesOf(runs.map(runOf), { top, imports: readImports(), diff: commitDiff(top) }).map(({ ending }) => ending);

const CODE = "p/src/a.ts";
const TEST = "p/src/a.test.ts";

test("a failure that ended with the code changed and the test left alone was a catch", () => {
    expect(endings(run(false, { [CODE]: "1" }), run(true, { [CODE]: "2" }))).toEqual(["caught"]);
});

test("one that ended with only the test changed was a false alarm, and with nothing changed a flaky test", () => {
    expect(endings(run(false, { [CODE]: "1" }), run(true, { [CODE]: "1", [TEST]: "2" }))).toEqual(["false alarm"]);
    expect(endings(run(false, { [CODE]: "1" }), run(true, { [CODE]: "1" }))).toEqual(["flaky"]);
});

test("a test edited in the same work, a change taken back and one elsewhere in its package are none of these, and one in another package leaves it flaky", () => {
    expect(endings(run(false, { [TEST]: "1" }), run(true, { [TEST]: "1", [CODE]: "2" }))).toEqual(["in the making"]);
    expect(endings(run(false, { [CODE]: "1" }), run(true, {}))).toEqual(["undone"]);
    expect(endings(run(false, {}), run(true, { "p/src/far.ts": "1" }))).toEqual(["unexplained"]);
    expect(endings(run(false, {}), run(true, { "q/src/other.ts": "1" }))).toEqual(["flaky"]);
});

test("on main, the change that fixed it is one to a file that broke it", () => {
    const main = (passes: boolean, base: string): RunRecord => run(passes, {}, base, "CI on main");
    expect(endings(main(true, first), main(false, second), main(true, first))).toEqual(["caught"]);
    expect(endings(main(true, second), main(false, second), main(true, first))).toEqual(["unexplained"]);
});

test("two pieces of work are followed apart, and what was found is kept once", () => {
    const runs = [run(false, { [CODE]: "1" }), run(true, { [CODE]: "2" }, first, "two")];
    expect(endings(...runs)).toEqual([]);
    const found = episodesOf([...runs, run(true, { [CODE]: "3" })].map(runOf), { top, imports: readImports(), diff: commitDiff(top) });
    const path = join(top, "kept", "episodes.jsonl");
    keepEpisodes(path, found);
    expect(keepEpisodes(path, found)).toEqual(found);
});
