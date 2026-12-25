import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CheckPlacement, checkProject, findTsconfig, type QueuedRun } from "./checker.js";

// Real compiler runs against throwaway fixture projects: the checker's whole job is what it relays and what
// it refuses, and only the real compiler can vouch for that.

const made: string[] = [];
const TSCONFIG = '{"compilerOptions":{"strict":true,"noEmit":true,"module":"nodenext"}}';
// A project of the given files, with the plain strict config unless one is given.
const fixture = (files: Readonly<Record<string, string>>): ((path: string) => string) => {
    const dir = mkdtempSync(join(tmpdir(), "lsp-checker-"));
    made.push(dir);
    for (const [path, text] of Object.entries({ "tsconfig.json": TSCONFIG, ...files })) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
    return (path) => join(dir, path);
};
const BROKEN = 'export const n: number = "nope";\n';

afterEach(() => {
    for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a type error is reported with its position, and only for the files asked about", async () => {
    const at = fixture({ "broken.ts": BROKEN, "clean.ts": "export const ok = true;\n" });
    const report = await checkProject(at("tsconfig.json"), [at("broken.ts")], undefined);
    expect(report).toEqual({ diagnostics: [expect.objectContaining({ file: at("broken.ts"), line: 1, code: 2322, category: "error" })], unavailable: [] });
    expect(await checkProject(at("tsconfig.json"), [at("clean.ts")], undefined)).toEqual({ diagnostics: [], unavailable: [] });
});

test("a config chain that does not load is a refusal, not a diagnostic", async () => {
    const at = fixture({ "tsconfig.json": '{"extends":"./nonexistent.json"}', "a.ts": BROKEN });
    expect(await checkProject(at("tsconfig.json"), [at("a.ts")], undefined)).toEqual({
        diagnostics: [],
        unavailable: [{ file: at("a.ts"), reason: expect.stringContaining("nonexistent.json") }],
    });
});

// The native compiler does not auto-include @types from parent node_modules directories the way the JS one does.
test("missing node globals are refused where an ancestor has the types, and a real error where none does", async () => {
    const at = fixture({ "pkg/tsconfig.json": TSCONFIG, "pkg/main.ts": "export const p = process.platform;\n" });
    const check = () => checkProject(at("pkg/tsconfig.json"), [at("pkg/main.ts")], undefined);
    expect(await check()).toMatchObject({ diagnostics: [{ file: at("pkg/main.ts"), category: "error" }], unavailable: [] });
    mkdirSync(at("node_modules"));
    symlinkSync(join(import.meta.dirname, "..", "..", "..", "node_modules", "@types"), at("node_modules/@types"));
    expect(await check()).toEqual({ diagnostics: [], unavailable: [{ file: at("pkg/main.ts"), reason: expect.stringContaining("parent node_modules/@types") }] });
});

test(".vue module-shape errors are dropped; the file's other errors stay real", async () => {
    const at = fixture({ "app.ts": `import Widget from "./Widget.vue";\nexport const w = Widget;\n${BROKEN}` });
    const report = await checkProject(at("tsconfig.json"), [at("app.ts")], undefined);
    expect(report.unavailable).toEqual([]);
    expect(report.diagnostics.map((d) => d.code)).toEqual([2322]);
});

// The build config excludes the tests, so a test file checked against it is in no program and comes back clean whatever is in it.
test("a file is checked against the nearest config, a test file against the tsconfig.test.json beside it", async () => {
    const at = fixture({
        "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, exclude: ["**/*.test.ts"] }),
        "tsconfig.test.json": JSON.stringify({ extends: "./tsconfig.json", exclude: [] }),
        "deep/a.test.ts": BROKEN,
        "plain/tsconfig.json": TSCONFIG,
    });
    expect(findTsconfig(at("deep/a.ts"))).toBe(at("tsconfig.json"));
    expect(findTsconfig(at("plain/a.test.ts"))).toBe(at("plain/tsconfig.json"));
    expect(findTsconfig(at("deep/a.test.ts"))).toBe(at("tsconfig.test.json"));
    const report = await checkProject(at("tsconfig.test.json"), [at("deep/a.test.ts")], undefined);
    expect(report.diagnostics.map((d) => d.code)).toEqual([2322]);
});

test("a file with no tsconfig above it is checked alone against the compiler's defaults", async () => {
    const at = fixture({ "alone.ts": BROKEN });
    rmSync(at("tsconfig.json"));
    expect(findTsconfig(at("alone.ts"))).toBeUndefined();
    expect((await checkProject(undefined, [at("alone.ts")], undefined)).diagnostics.map((d) => d.code)).toEqual([2322]);
});

// `placement` is how a check reaches another namespace; here it swaps the compiler for a process failing the named way.
const standIn = (script: string): CheckPlacement => ({ enter: () => ({ command: "/bin/sh", args: ["-c", script] }) });
// queue.ts's queue-run, stood in by a shell that says what queue-run would and then runs the compiler, or does not.
const standInQueue = (script: string, said: string[] = []): QueuedRun => ({ command: "/bin/sh", args: ["-c", script, "queue-run"], say: (text) => void said.push(text) });

test.each([
    ["a crash", "echo 'panic: runtime error: index out of range' >&2; exit 2", "the checker exited with code 2: panic: runtime error: index out of range"],
    [
        "a crash that had already printed part of the program's errors",
        "echo 'a.ts(1,14): error TS2322: half a verdict'; echo 'fatal error: out of memory' >&2; exit 2",
        "the checker exited with code 2: fatal error: out of memory",
    ],
    ["a kill that was not this checker's own timeout", "kill -KILL $$", "the checker was killed by SIGKILL"],
    // The --pretty layout, standing in for whatever shape a compiler release moves the machine format to.
    [
        "errors announced by the exit code in a form the reader does not parse",
        "echo 'a.ts:1:14 - error TS2322: not this shape'; exit 1",
        "the checker reported errors in a form this reader does not parse: a.ts:1:14 - error TS2322: not this shape",
    ],
])("%s is refused, never read as a clean file", async (_name, script, reason) => {
    const at = fixture({ "a.ts": BROKEN });
    expect(await checkProject(at("tsconfig.json"), [at("a.ts")], standIn(script))).toEqual({ diagnostics: [], unavailable: [{ file: at("a.ts"), reason }] });
});

test("a run past the caller's limit is refused with that limit, though what it started still holds its output", async () => {
    const at = fixture({ "a.ts": BROKEN });
    // The shell is killed; what it started outlives it with the pipes, as a queue-run's gate would, and marks when it
    // lets them go: the answer comes first.
    const report = await checkProject(at("tsconfig.json"), [at("a.ts")], standIn(`(sleep 20; touch '${at("released")}') & wait`), { timeoutMs: 1_000 });
    expect(existsSync(at("released"))).toBe(false);
    expect(report).toEqual({ diagnostics: [], unavailable: [{ file: at("a.ts"), reason: "the checker did not answer within 1s" }] });
});

test("a queued run says what it waited for and hands back the compiler's own verdict", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const said: string[] = [];
    const queue = standInQueue('echo "[memory-room] waited 3s, starting." >&2; exec "$@"', said);
    const report = await checkProject(at("tsconfig.json"), [at("a.ts")], undefined, { queue });
    expect(report).toMatchObject({ diagnostics: [{ file: at("a.ts"), code: 2322 }], unavailable: [] });
    expect(said.join("")).toBe("[memory-room] waited 3s, starting.\n");
});

test("a queue that did not start the compiler is a refusal in the queue's own words, not a compiler crash", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const queue = standInQueue("echo 'holding it' >&2; echo 'not started: 0.1 GiB free' >&2; exit 75");
    expect(await checkProject(at("tsconfig.json"), [at("a.ts")], undefined, { queue })).toEqual({
        diagnostics: [],
        unavailable: [{ file: at("a.ts"), reason: "the sandbox's queue did not start the checker: not started: 0.1 GiB free" }],
    });
});

// The sandbox's turn-end check names whose change a run checks (INTENTIC_WORK_OF), so its memory and CPU are that
// conversation's on /agents: the variables reach the compiler, entered or queued, laid over this process's own.
test("the environment a run is handed reaches it, entered or queued", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const echoed = 'echo "a.ts(1,1): error TS2322: $LSP_RUN_PROBE ${PATH:+path}"; exit 1';
    const messages = async (placement: CheckPlacement | undefined, queue: QueuedRun | undefined): Promise<string[]> =>
        (await checkProject(at("tsconfig.json"), [at("a.ts")], placement, { queue }, { LSP_RUN_PROBE: "conv-a" })).diagnostics.map((d) => d.message);
    expect(await messages(standIn(echoed), undefined)).toEqual(["conv-a path"]);
    expect(await messages(undefined, standInQueue(echoed))).toEqual(["conv-a path"]);
});
