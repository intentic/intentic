import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CheckPlacement, checkProject, findTsconfig, type QueuedRun } from "./checker.js";

// Real compiler runs against throwaway fixture projects: the checker's whole job is what it relays and what
// it refuses, and only the real compiler can vouch for that.

const made: string[] = [];
const fixture = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "lsp-checker-"));
    made.push(dir);
    return dir;
};

afterEach(() => {
    for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const TSCONFIG = '{"compilerOptions":{"strict":true,"noEmit":true,"module":"nodenext"}}';

test("a clean project answers with no diagnostics and no refusal", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const file = join(dir, "a.ts");
    writeFileSync(file, "export const n: number = 1;\n");
    const report = await checkProject(join(dir, "tsconfig.json"), [file], undefined);
    expect(report.unavailable).toEqual([]);
    expect(report.diagnostics).toEqual([]);
});

test("a type error is reported with its position", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const file = join(dir, "a.ts");
    writeFileSync(file, 'export const n: number = "nope";\n');
    const report = await checkProject(join(dir, "tsconfig.json"), [file], undefined);
    expect(report.unavailable).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
    expect(report.diagnostics[0]).toMatchObject({ file, line: 1, code: 2322, category: "error" });
});

test("the report covers only the asked files, though the whole project was checked", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const clean = join(dir, "clean.ts");
    writeFileSync(clean, "export const ok = true;\n");
    writeFileSync(join(dir, "broken.ts"), 'export const n: number = "nope";\n');
    const report = await checkProject(join(dir, "tsconfig.json"), [clean], undefined);
    expect(report.diagnostics).toEqual([]);
    expect(report.unavailable).toEqual([]);
});

test("a config chain that does not load is a refusal, not a diagnostic", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), '{"extends":"./nonexistent.json"}');
    const file = join(dir, "a.ts");
    writeFileSync(file, "export const n: number = 1;\n");
    const report = await checkProject(join(dir, "tsconfig.json"), [file], undefined);
    expect(report.diagnostics).toEqual([]);
    expect(report.unavailable).toHaveLength(1);
    expect(report.unavailable[0]?.reason).toContain("nonexistent.json");
});

/* The native compiler does not auto-include @types from parent node_modules directories the way the JS one does. */
test("missing node globals with an ancestor @types directory is a refusal", async () => {
    const dir = fixture();
    const realTypes = join(import.meta.dirname, "..", "..", "..", "node_modules", "@types");
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(realTypes, join(dir, "node_modules", "@types"));
    mkdirSync(join(dir, "pkg"));
    writeFileSync(join(dir, "pkg", "tsconfig.json"), TSCONFIG);
    const file = join(dir, "pkg", "main.ts");
    writeFileSync(file, "export const p = process.platform;\n");
    const report = await checkProject(join(dir, "pkg", "tsconfig.json"), [file], undefined);
    expect(report.diagnostics).toEqual([]);
    expect(report.unavailable[0]?.reason).toContain("parent node_modules/@types");
});

test("without any ancestor @types, missing node globals are a real error and reported", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const file = join(dir, "main.ts");
    writeFileSync(file, "export const p = process.platform;\n");
    const report = await checkProject(join(dir, "tsconfig.json"), [file], undefined);
    expect(report.unavailable).toEqual([]);
    expect(report.diagnostics.some((d) => d.code === 2591 || d.code === 2580)).toBe(true);
});

test(".vue module-shape errors are dropped; the file's other errors stay real", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const file = join(dir, "app.ts");
    writeFileSync(file, 'import Widget from "./Widget.vue";\nexport const w = Widget;\nexport const n: number = "nope";\n');
    const report = await checkProject(join(dir, "tsconfig.json"), [file], undefined);
    expect(report.unavailable).toEqual([]);
    expect(report.diagnostics.map((d) => d.code)).toEqual([2322]);
});

test("a file with no tsconfig above it is checked alone against the compiler's defaults", async () => {
    const dir = fixture();
    const file = join(dir, "alone.ts");
    writeFileSync(file, 'export const n: number = "nope";\n');
    expect(findTsconfig(file)).toBeUndefined();
    const report = await checkProject(undefined, [file], undefined);
    expect(report.diagnostics.some((d) => d.code === 2322)).toBe(true);
});

test("findTsconfig finds the nearest config walking up", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    mkdirSync(join(dir, "deep", "deeper"), { recursive: true });
    const file = join(dir, "deep", "deeper", "a.ts");
    writeFileSync(file, "export {};\n");
    expect(findTsconfig(file)).toBe(join(dir, "tsconfig.json"));
});

/* The build config excludes the tests, so a test file checked against it is in no program and comes back clean whatever is in it. */
test("a test file is checked against the tsconfig.test.json beside the build config, where one exists", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, exclude: ["**/*.test.ts"] }));
    writeFileSync(join(dir, "tsconfig.test.json"), JSON.stringify({ extends: "./tsconfig.json", exclude: [] }));
    const testFile = join(dir, "a.test.ts");
    writeFileSync(testFile, 'export const n: number = "nope";\n');
    writeFileSync(join(dir, "a.ts"), "export {};\n");
    expect(findTsconfig(testFile)).toBe(join(dir, "tsconfig.test.json"));
    expect(findTsconfig(join(dir, "a.ts"))).toBe(join(dir, "tsconfig.json"));
    const excluded = await checkProject(join(dir, "tsconfig.json"), [testFile], undefined);
    expect(excluded.diagnostics).toEqual([]);
    const included = await checkProject(findTsconfig(testFile), [testFile], undefined);
    expect(included.diagnostics.map((d) => d.code)).toEqual([2322]);
});

test("a test file with no tsconfig.test.json beside its config is checked against the build config", async () => {
    const dir = fixture();
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    const testFile = join(dir, "a.test.ts");
    writeFileSync(testFile, "export {};\n");
    expect(findTsconfig(testFile)).toBe(join(dir, "tsconfig.json"));
});

// `placement` is how a check reaches another namespace; here it swaps the compiler for a process failing the named way.
const standIn = (script: string): CheckPlacement => ({ enter: () => ({ command: "/bin/sh", args: ["-c", script] }) });

describe("a checker run that is no verdict is refused, never read as a clean file", () => {
    const brokenFile = (): { tsconfig: string; file: string } => {
        const dir = fixture();
        writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
        const file = join(dir, "a.ts");
        writeFileSync(file, 'export const n: number = "nope";\n');
        return { tsconfig: join(dir, "tsconfig.json"), file };
    };

    test("a crash", async () => {
        const { tsconfig, file } = brokenFile();
        const report = await checkProject(tsconfig, [file], standIn("echo 'panic: runtime error: index out of range' >&2; exit 2"));
        expect(report).toEqual({
            diagnostics: [],
            unavailable: [{ file, reason: "the checker exited with code 2: panic: runtime error: index out of range" }],
        });
    });

    test("a crash that had already printed part of the program's errors", async () => {
        const { tsconfig, file } = brokenFile();
        const report = await checkProject(tsconfig, [file], standIn("echo 'a.ts(1,14): error TS2322: half a verdict'; echo 'fatal error: out of memory' >&2; exit 2"));
        expect(report).toEqual({ diagnostics: [], unavailable: [{ file, reason: "the checker exited with code 2: fatal error: out of memory" }] });
    });

    test("a kill that was not this checker's own timeout", async () => {
        const { tsconfig, file } = brokenFile();
        const report = await checkProject(tsconfig, [file], standIn("kill -KILL $$"));
        expect(report).toEqual({ diagnostics: [], unavailable: [{ file, reason: "the checker was killed by SIGKILL" }] });
    });

    test("errors announced by the exit code in a form the reader does not parse", async () => {
        const { tsconfig, file } = brokenFile();
        // The --pretty layout, standing in for whatever shape a compiler release moves the machine format to.
        const report = await checkProject(tsconfig, [file], standIn("echo 'a.ts:1:14 - error TS2322: not this shape'; exit 1"));
        expect(report).toEqual({
            diagnostics: [],
            unavailable: [{ file, reason: "the checker reported errors in a form this reader does not parse: a.ts:1:14 - error TS2322: not this shape" }],
        });
    });
});

// queue.ts's queue-run, stood in by a shell that says what queue-run would and then runs the compiler, or does not.
const standInQueue = (script: string, said: string[]): QueuedRun => ({ command: "/bin/sh", args: ["-c", script, "queue-run"], say: (text) => void said.push(text) });

describe("a run the caller queues or bounds", () => {
    const project = (source: string) => {
        const dir = fixture();
        writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
        const file = join(dir, "a.ts");
        writeFileSync(file, source);
        return { tsconfig: join(dir, "tsconfig.json"), file };
    };

    test("starts behind the queue, which hands the compiler's own verdict back and says on the way what it waited for", async () => {
        const { tsconfig, file } = project('export const n: number = "nope";\n');
        const said: string[] = [];
        const queue = standInQueue('echo "[memory-room] lsp-diag: waited 3s for memory, 4.0 GiB free — starting." >&2; exec "$@"', said);
        const report = await checkProject(tsconfig, [file], undefined, { queue });
        expect(report.unavailable).toEqual([]);
        expect(report.diagnostics).toHaveLength(1);
        expect(report.diagnostics[0]).toMatchObject({ file, line: 1, code: 2322, category: "error" });
        expect(said.join("")).toBe("[memory-room] lsp-diag: waited 3s for memory, 4.0 GiB free — starting.\n");
    });

    test("a queue that did not start the compiler is a refusal in the queue's own words, not a compiler crash", async () => {
        const { tsconfig, file } = project("export const n: number = 1;\n");
        const notStarted = "[memory-room] lsp-diag: not started: after 15m the sandbox still had 0.1 GiB free. Run it again once memory is free.";
        const queue = standInQueue(`echo '[memory-room] lsp-diag: holding it' >&2; echo '${notStarted}' >&2; exit 75`, []);
        const report = await checkProject(tsconfig, [file], undefined, { queue });
        expect(report).toEqual({ diagnostics: [], unavailable: [{ file, reason: `the sandbox's queue did not start the checker: ${notStarted}` }] });
    });

    test("a run past the caller's limit is refused with that limit, though what it started still holds its output", async () => {
        const { tsconfig, file } = project("export const n: number = 1;\n");
        // The shell is killed; what it started outlives it with the pipes, as a queue-run's gate would, and marks when it
        // lets them go: the answer comes first.
        const released = join(dirname(file), "released");
        const report = await checkProject(tsconfig, [file], standIn(`(sleep 20; touch '${released}') & wait`), { timeoutMs: 1_000 });
        expect(existsSync(released)).toBe(false);
        expect(report).toEqual({ diagnostics: [], unavailable: [{ file, reason: "the checker did not answer within 1s" }] });
    });
});

// The sandbox's turn-end check names whose change a run checks (INTENTIC_WORK_OF), so its memory and CPU are that
// conversation's on /agents: the variables reach the compiler, entered or queued, laid over this process's own.
describe("the environment a run is handed", () => {
    const echoed = 'echo "a.ts(1,1): error TS2322: $LSP_RUN_PROBE ${PATH:+path}"; exit 1';
    const project = () => {
        const dir = fixture();
        writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
        const file = join(dir, "a.ts");
        writeFileSync(file, "export {};\n");
        return { tsconfig: join(dir, "tsconfig.json"), file };
    };

    test("reaches a compiler entered into another namespace", async () => {
        const { tsconfig, file } = project();
        const report = await checkProject(tsconfig, [file], standIn(echoed), {}, { LSP_RUN_PROBE: "conv-a" });
        expect(report.diagnostics.map((each) => each.message)).toEqual(["conv-a path"]);
    });

    test("reaches the queue a run starts behind, and so the compiler it becomes", async () => {
        const { tsconfig, file } = project();
        const queue = standInQueue(echoed, []);
        const report = await checkProject(tsconfig, [file], undefined, { queue }, { LSP_RUN_PROBE: "conv-b" });
        expect(report.diagnostics.map((each) => each.message)).toEqual(["conv-b path"]);
    });
});
