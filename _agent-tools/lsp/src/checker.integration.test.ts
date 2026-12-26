import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CheckPlacement, checkLoose, checkProject, type QueuedRun } from "./checker.js";
import type { Project } from "./project.js";

// Real checks of throwaway fixture projects: the checker's whole job is what it relays and what it refuses, and only the
// real `bun check` can vouch for that.

const made: string[] = [];
const TSCONFIG = '{"compilerOptions":{"strict":true,"noEmit":true,"module":"nodenext","types":[]}}';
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
const projectAt = (tsconfig: string): Project => ({ tsconfig, name: "fixture" });
const BROKEN = 'export const n: number = "nope";\n';

// Kept states of the fixtures' projects go to a home of this suite's own.
const cacheHome = process.env["XDG_CACHE_HOME"];
beforeAll(() => {
    process.env["XDG_CACHE_HOME"] = mkdtempSync(join(tmpdir(), "lsp-cache-"));
});
afterAll(() => {
    rmSync(process.env["XDG_CACHE_HOME"] ?? "", { recursive: true, force: true });
    if (cacheHome === undefined) {
        delete process.env["XDG_CACHE_HOME"];
    } else {
        process.env["XDG_CACHE_HOME"] = cacheHome;
    }
});
afterEach(() => {
    for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("every error of the project is reported with its position, and every file it is made of", async () => {
    const at = fixture({
        "lib.ts": "export const id = (n: number): number => n;\n",
        "uses.ts": 'import { id } from "./lib.js";\nexport const x = id("1");\n',
        "broken.ts": BROKEN,
    });
    const check = await checkProject(projectAt(at("tsconfig.json")));
    expect(check).toMatchObject({
        diagnostics: [
            { file: at("broken.ts"), line: 1, column: 14, code: 2322, category: "error" },
            { file: at("uses.ts"), line: 2, column: 21, code: 2345, category: "error" },
        ],
        syntaxOnly: false,
    });
    expect("files" in check && [...check.files].filter((file) => file.startsWith(at(""))).toSorted()).toEqual([
        at("broken.ts"),
        at("lib.ts"),
        at("uses.ts"),
    ]);
});

// The state a check keeps is the next one's start, so what it must not do is answer from it for a file that moved on.
test("a check that starts from the last one's state finds what changed since, in the changed file and its importers, and what was put right", async () => {
    const lib = "export const id = (n: number): number => n;\n";
    const at = fixture({ "lib.ts": lib, "uses.ts": 'import { id } from "./lib.js";\nexport const x: number = id(1);\n' });
    const errors = async (): Promise<string[]> => {
        const check = await checkProject(projectAt(at("tsconfig.json")));
        return "failure" in check ? [check.failure] : check.diagnostics.map((d) => `${d.file} ${String(d.code)}`);
    };
    expect(await errors()).toEqual([]);
    writeFileSync(at("lib.ts"), lib.replace("): number => n", "): string => String(n)"));
    expect(await errors()).toEqual([`${at("uses.ts")} 2322`]);
    writeFileSync(at("lib.ts"), lib);
    expect(await errors()).toEqual([]);
    rmSync(at("lib.ts"));
    expect(await errors()).toEqual([`${at("uses.ts")} 2307`]);
});

test("a syntax error stops the checker before types, and the check says so", async () => {
    const at = fixture({ "broken.ts": BROKEN, "syntax.ts": "export const b = (;\n" });
    expect(await checkProject(projectAt(at("tsconfig.json")))).toMatchObject({
        diagnostics: [{ file: at("syntax.ts"), code: 1109 }],
        syntaxOnly: true,
    });
});

test("a config chain that does not load is a refusal, not a diagnostic", async () => {
    const at = fixture({ "tsconfig.json": '{"extends":"./nonexistent.json"}', "a.ts": BROKEN });
    expect(await checkProject(projectAt(at("tsconfig.json")))).toEqual({ failure: expect.stringContaining("nonexistent.json") });
});

test("a name only a types package declares is a refusal where the project's own TypeScript would have taken the package in, an error elsewhere", async () => {
    const of = async (typescript: string) => {
        const at = fixture({
            "tsconfig.json": '{"compilerOptions":{"strict":true,"noEmit":true}}',
            "main.ts": "export const cwd: string = process.cwd();\n",
            "node_modules/@types/node/index.d.ts": "declare const process: { cwd(): string };\n",
            "node_modules/typescript/package.json": JSON.stringify({ version: typescript }),
        });
        return await checkProject(projectAt(at("tsconfig.json")));
    };
    expect(await of("5.9.3")).toMatchObject({ failure: expect.stringContaining("@types") });
    expect(await of("7.1.2")).toMatchObject({ diagnostics: [{ code: 2591 }] });
});

test("a composite project, which emits when built, is checked without emitting", async () => {
    const at = fixture({ "tsconfig.json": '{"compilerOptions":{"strict":true,"composite":true,"outDir":"dist","types":[]}}', "a.ts": BROKEN });
    expect(await checkProject(projectAt(at("tsconfig.json")))).toMatchObject({ diagnostics: [{ file: at("a.ts"), code: 2322 }] });
    expect(existsSync(at("dist"))).toBe(false);
});

test("without a mapper, .vue module-shape errors are dropped; the file's other errors stay real", async () => {
    const at = fixture({ "app.ts": `import Widget from "./Widget.vue";\nexport const w = Widget;\n${BROKEN}` });
    expect(await checkProject(projectAt(at("tsconfig.json")))).toMatchObject({ diagnostics: [{ file: at("app.ts"), code: 2322 }] });
});

test("a file with no tsconfig above it is checked alone against the compiler's defaults", async () => {
    const at = fixture({ "alone.ts": BROKEN });
    rmSync(at("tsconfig.json"));
    expect(await checkLoose([at("alone.ts")])).toMatchObject({ diagnostics: [{ file: at("alone.ts"), code: 2322 }] });
});

// `placement` is how a check reaches another namespace; here it swaps the checker for a process failing the named way.
const standIn = (script: string): CheckPlacement => ({ enter: () => ({ command: "/bin/sh", args: ["-c", script] }) });
// queue.ts's queue-run, stood in by a shell that says what queue-run would and then runs the checker, or does not.
const standInQueue = (script: string, said: string[] = []): QueuedRun => ({
    command: "/bin/sh",
    args: ["-c", script, "queue-run"],
    say: (text) => void said.push(text),
});

test.each([
    ["a crash", "echo 'panic: index out of range' >&2; exit 134", "the checker exited with code 134: panic: index out of range"],
    [
        "a crash that had already printed part of the program's errors",
        "echo 'a.ts(1,14): error TS2322: half a verdict'; echo 'out of memory' >&2; exit 3",
        "the checker exited with code 3: out of memory",
    ],
    ["a kill that was not this checker's own timeout", "kill -KILL $$", "the checker was killed by SIGKILL"],
    // The --pretty layout, standing in for whatever shape a release moves the machine format to.
    [
        "errors announced by the exit code in a form the reader does not parse",
        "echo 'a.ts:1:14 - error TS2322: not this shape'; exit 1",
        "the checker reported errors in a form this reader does not parse: a.ts:1:14 - error TS2322: not this shape",
    ],
    ["a clean exit that names nothing it checked", "exit 0", "the checker did not say what it checked"],
])("%s is refused, never read as a clean project", async (_name, script, failure) => {
    const at = fixture({ "a.ts": BROKEN });
    expect(await checkProject(projectAt(at("tsconfig.json")), { placement: standIn(script) })).toEqual({ failure });
});

test("a run past the caller's limit is refused with that limit, though what it started still holds its output", async () => {
    const at = fixture({ "a.ts": BROKEN });
    // The shell is killed; what it started outlives it with the pipes, as a queue-run's gate would, and marks when it
    // lets them go: the answer comes first.
    const placement = standIn(`(sleep 20; touch '${at("released")}') & wait`);
    const check = await checkProject(projectAt(at("tsconfig.json")), { placement, limits: { timeoutMs: 1_000 } });
    expect(existsSync(at("released"))).toBe(false);
    expect(check).toEqual({ failure: "the checker did not answer within 1s" });
});

test("a queued run says what it waited for, not the checker's own totals, and hands back its verdict", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const said: string[] = [];
    const queue = standInQueue('echo "[memory-room] waited 3s, starting." >&2; exec "$@"', said);
    expect(await checkProject(projectAt(at("tsconfig.json")), { limits: { queue } })).toMatchObject({
        diagnostics: [{ file: at("a.ts"), code: 2322 }],
    });
    expect(said.join("")).toBe("[memory-room] waited 3s, starting.\n");
});

test("a queue that did not start the checker is a refusal in the queue's own words, not a crash", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const queue = standInQueue("echo 'holding it' >&2; echo 'not started: 0.1 GiB free' >&2; exit 75");
    expect(await checkProject(projectAt(at("tsconfig.json")), { limits: { queue } })).toEqual({
        failure: "the sandbox's queue did not start the checker: not started: 0.1 GiB free",
    });
});

// The sandbox's turn-end check names whose change a run checks (INTENTIC_WORK_OF), so its memory and CPU are that
// conversation's on /agents: the variables reach the checker, entered or queued, laid over this process's own.
test("the environment a run is handed reaches it, entered or queued", async () => {
    const at = fixture({ "a.ts": BROKEN });
    const echoed = 'echo "a.ts(1,1): error TS2322: $LSP_RUN_PROBE ${PATH:+path}"; echo /a.ts; exit 1';
    const env = { LSP_RUN_PROBE: "conv-a" };
    const said = { diagnostics: [{ message: "conv-a path" }] };
    expect(await checkProject(projectAt(at("tsconfig.json")), { placement: standIn(echoed), env })).toMatchObject(said);
    expect(await checkProject(projectAt(at("tsconfig.json")), { limits: { queue: standInQueue(echoed) }, env })).toMatchObject(said);
});
