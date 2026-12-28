// What `suites` discovers in a package that holds build output beside its source: a stale pruned `deploy/` copy (what
// failed verify-platform on 2026-09-26), a directory only the package's .gitignore names, and one only its bunfig
// names. Every stale file throws when loaded, so a run that picks one up fails, and each file that runs records its
// name, so the run is judged by exactly what it ran.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("a name picks tests by name and is no path filter, and a name no test has fails the run", () => {
    writeFileSync(join(root, "src/more.test.ts"), `${KEPT("a longer name")}test("another", () => { throw new Error("on purpose"); });\n`);
    writeFileSync(join(root, "src/more.integration.test.ts"), STALE("not asked for"));
    // Only the unit file holds the name; the integration run, which finds none, does not fail the whole.
    expect(suites("src/more.test.ts", "src/kept", "-t", "a longer name")).toMatchObject({ status: 0, ran: ["a longer name"] });
    writeFileSync(trace, "");
    expect(suites("--test-name-pattern=^kept$", "src/kept")).toMatchObject({ status: 0, ran: ["kept"] });
    writeFileSync(trace, "");
    const none = suites("src/kept", "-t", "no such test");
    expect(none).toMatchObject({ status: 1, ran: [] });
    expect(none.output).toContain("suites: no test has a name like that");
});

test("the parts of a sharded run hold every file of both kinds once between them, and a filter is never cut down", () => {
    const names = ["one", "two", "three"];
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

test("a run that fails takes what its tests left in the temp directory, and its home, with it", () => {
    writeFileSync(join(root, "src/leaves.test.ts"), LEAVES(`throw new Error("on purpose");`));
    expect(suites("leaves")).toMatchObject({ status: 1, ran: [expect.stringContaining("/left-"), expect.stringContaining("/suites-home-")].toSorted() });
    expect(left().filter((path) => existsSync(path))).toEqual([]);
});

test("a run told to stop takes them too", async () => {
    writeFileSync(join(root, "src/leaves.test.ts"), LEAVES("await new Promise(() => setInterval(() => {}, 1000));"));
    const run = spawn("node", [SUITES, "leaves"], { cwd: root, stdio: "ignore", env: { ...process.env, SUITES_TEST_TRACE: trace, TEST_WORKERS: "1" } });
    await waitFor(() => expect(left()).toHaveLength(2));
    expect(left().filter((path) => existsSync(path))).toHaveLength(2);

    run.kill("SIGTERM");

    expect((await once(run, "exit"))[0]).toBe(143);
    expect(left().filter((path) => existsSync(path))).toEqual([]);
});
