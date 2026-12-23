// What `suites` discovers in a package that holds build output beside its source: a stale pruned `deploy/` copy (what
// failed verify-platform on 2026-09-26), a directory only the package's .gitignore names, and one only its bunfig
// names. Every stale file throws when loaded, so a run that picks one up fails, and each file that runs records its
// name, so the run is judged by exactly what it ran.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { waitFor } from "./bun.js";

const SUITES = join(import.meta.dir, "../bin/suites.mjs");

const KEPT = (name: string): string =>
    `import { appendFileSync } from "node:fs";\ntest("${name}", () => { appendFileSync(process.env.SUITES_TEST_TRACE!, "${name}\\n"); });\n`;
const STALE = (name: string): string =>
    `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.SUITES_TEST_TRACE!, "${name}\\n");\nthrow new Error("Cannot find module '@intentic/gone'");\n`;

let root = "";
let traceDir = "";
let trace = "";
let reports = "";

beforeEach(() => {
    reports = "";
    shard = "";
    root = mkdtempSync(join(tmpdir(), "suites-discovery-"));
    // Outside the package, so the trace is no file of the run's own.
    traceDir = mkdtempSync(join(tmpdir(), "suites-trace-"));
    trace = join(traceDir, "ran");
    const files = {
        "package.json": JSON.stringify({ name: "@example/pkg" }),
        ".gitignore": "build-out/\n",
        "bunfig.toml": `[test]\npathIgnorePatterns = ["**/__fixtures__/**"]\n`,
        "src/kept.test.ts": KEPT("kept"),
        "src/kept.integration.test.ts": KEPT("kept.integration"),
        "deploy/src/stale.test.ts": STALE("deploy unit"),
        "deploy/src/stale.integration.test.ts": STALE("deploy integration"),
        "build-out/stale.test.ts": STALE("gitignored unit"),
        "src/__fixtures__/stale.test.ts": STALE("bunfig-ignored unit"),
    };
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
    writeFileSync(trace, "");
    spawnSync("git", ["init", "-q"], { cwd: root });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(traceDir, { recursive: true, force: true });
});

let shard = "";

const suites = (...args: string[]) => {
    const result = spawnSync("node", [SUITES, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, SUITES_SHARD: shard, SUITES_TEST_TRACE: trace, TEST_WORKERS: "1", TEST_TIMINGS_DIR: join(traceDir, "timings"), SUITES_JUNIT_DIR: reports },
    });
    const ran = readFileSync(trace, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .toSorted();
    return { status: result.status, output: `${result.stdout}${result.stderr}`, ran };
};

test("a whole run discovers the source's tests and none under build output, gitignored or bunfig-ignored directories", () => {
    const { status, output, ran } = suites();
    expect({ status, ran }).toEqual({ status: 0, ran: ["kept", "kept.integration"] });
    expect(output).not.toContain("@intentic/gone");
});

test("a path filter chooses among the same files: one that names only stale output finds nothing", () => {
    const { status, output, ran } = suites("stale");
    expect({ status, ran }).toEqual({ status: 1, ran: [] });
    expect(output).toContain(`suites: no test file's path contains "stale"`);
});

test("a path filter that names source runs it, still past the stale copies beside it", () => {
    const { status, ran } = suites("kept");
    expect({ status, ran }).toEqual({ status: 0, ran: ["kept", "kept.integration"] });
});

test("filtered runs merge with earlier per-file timing history", () => {
    writeFileSync(join(root, "src/other.test.ts"), KEPT("other"));
    expect(suites("src/kept.test.ts").status).toBe(0);
    expect(suites("src/other.test.ts").status).toBe(0);
    const histories = readdirSync(join(traceDir, "timings")).filter((name) => name.includes(".unit."));
    const latest = histories
        .map((name) => ({ name, modified: Bun.file(join(traceDir, "timings", name)).lastModified }))
        .toSorted((a, b) => b.modified - a.modified)[0]!;
    const history = readFileSync(join(traceDir, "timings", latest.name), "utf8");
    expect(history).toContain("kept.test.ts");
    expect(history).toContain("other.test.ts");
});

test("the parts of a sharded run hold every file of both kinds once between them, and a filter is never cut down", () => {
    const names = ["one", "two", "three", "four", "five"];
    for (const name of names) {
        writeFileSync(join(root, `src/${name}.test.ts`), KEPT(name));
        writeFileSync(join(root, `src/${name}.integration.test.ts`), KEPT(`${name}.integration`));
    }
    const everything = ["kept", ...names].flatMap((name) => [name, `${name}.integration`]).toSorted();
    const parts = ["1/2", "2/2"].map((part) => {
        shard = part;
        writeFileSync(trace, "");
        const { status, ran } = suites();
        expect({ part, status }).toEqual({ part, status: 0 });
        expect(ran).not.toEqual(everything);
        return ran;
    });
    expect(parts.flat().toSorted()).toEqual(everything);
    for (const part of ["1/2", "2/2"]) {
        shard = part;
        writeFileSync(trace, "");
        expect(suites("src/kept.test.ts").ran).toEqual(["kept"]);
    }
    shard = "3/2";
    writeFileSync(trace, "");
    const misread = suites();
    expect({ status: misread.status, ran: misread.ran }).toEqual({ status: 1, ran: [] });
    expect(misread.output).toContain('SUITES_SHARD is "3/2"');
});

test("reports both kinds in a new directory and keeps a failing test's exit status", () => {
    reports = join(traceDir, "reports", "nested");
    writeFileSync(join(root, "src/fails.test.ts"), `test("fails", () => expect("broken").toBe("working"));\n`);
    const { status } = suites();
    expect(status).toBe(1);
    const unit = readFileSync(join(reports, "_example_pkg.unit.xml"), "utf8");
    expect(unit).toContain('name="fails"');
    expect(unit).toContain("<failure");
    expect(readFileSync(join(reports, "_example_pkg.integration.xml"), "utf8")).toContain('name="kept.integration"');
});

// Says where it is and leaves a fixture behind, as a suite that never cleans up does; `then` is how its test goes on.
const LEAVES = (then: string): string =>
    `import { appendFileSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
test("leaves", async () => {
    appendFileSync(process.env.SUITES_TEST_TRACE!, [mkdtempSync(join(tmpdir(), "left-")), homedir(), ""].join("\\n"));
    ${then}
});
`;

const left = (): string[] => readFileSync(trace, "utf8").split("\n").filter((line) => line !== "");

for (const [ending, then, status] of [
    ["passes", "", 0],
    ["fails", `throw new Error("on purpose");`, 1],
] as const) {
    test(`a run that ${ending} takes what its tests left in the temp directory, and its home, with it`, () => {
        writeFileSync(join(root, "src/leaves.test.ts"), LEAVES(then));

        expect(suites("leaves")).toMatchObject({ status, ran: [expect.stringContaining("/left-"), expect.stringContaining("/suites-home-")].toSorted() });

        expect(left()).toHaveLength(2);
        expect(left().filter((path) => existsSync(path))).toEqual([]);
    });
}

test("a run told to stop takes them too", async () => {
    writeFileSync(join(root, "src/leaves.test.ts"), LEAVES("await new Promise(() => setInterval(() => {}, 1000));"));
    const run = spawn("node", [SUITES, "leaves"], { cwd: root, stdio: "ignore", env: { ...process.env, SUITES_TEST_TRACE: trace, TEST_WORKERS: "1" } });
    await waitFor(() => expect(left()).toHaveLength(2));
    expect(left().filter((path) => existsSync(path))).toHaveLength(2);

    run.kill("SIGTERM");

    expect((await once(run, "exit"))[0]).toBe(143);
    expect(left().filter((path) => existsSync(path))).toEqual([]);
});
