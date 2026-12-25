import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type JsExecutionPlan, runJs } from "./js-runtime.js";

/* The RUNNER honouring a plan, real `node` subprocesses on purpose: the permission flags ARE the fence, and only the real runtime can vouch for them. */

const tree = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "js-runtime-"));
    writeFileSync(join(dir, "a.txt"), "hello");
    return dir;
};

const run = (dir: string, code: string, overrides: Partial<JsExecutionPlan> = {}, options: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
    runJs({ cwd: dir, env: {}, readRoots: [dir], writeRoots: [dir], allowSpawn: false, ...overrides }, code, {
        timeoutMs: 15_000,
        signal: new AbortController().signal,
        placement: undefined,
        ...options,
    });

// Says, for each thing a script might try, whether the runtime let it.
const PROBE = `
    const fs = await import("node:fs/promises");
    const cp = await import("node:child_process");
    const tried = async (what, act) => console.log(what, await Promise.resolve().then(act).then(() => "ok", (error) => error.code));
    await tried("read", () => fs.readFile("a.txt", "utf8"));
    await tried("write", () => fs.writeFile("b.txt", "x"));
    await tried("outside", () => fs.readFile("/etc/hostname"));
    await tried("spawn", () => cp.execSync("echo hi"));`;

test.each<[string, Partial<JsExecutionPlan>, readonly string[]]>([
    ["its own folder", {}, ["read ok", "write ok", "outside ERR_ACCESS_DENIED", "spawn ERR_ACCESS_DENIED"]],
    ["reads alone", { writeRoots: [] }, ["read ok", "write ERR_ACCESS_DENIED", "outside ERR_ACCESS_DENIED", "spawn ERR_ACCESS_DENIED"]],
    ["programs of its own", { allowSpawn: true }, ["read ok", "write ok", "outside ERR_ACCESS_DENIED", "spawn ok"]],
])("the fence is Node's own, refusing inside the process what the plan does not grant: a plan with %s", async (_what, overrides, said) => {
    const result = await run(tree(), PROBE, overrides);
    // The flags' own warning is kept out of stderr.
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, stderr: "" });
    expect(result.stdout.trim().split("\n")).toEqual([...said]);
});

test("a script gets the plan's env, and one that throws reports its failure as an exit, not as a broken tool", async () => {
    const result = await run(tree(), "console.log(process.env.JS_RUNTIME_PROBE); throw new Error('deliberate');", { env: { JS_RUNTIME_PROBE: "42" } });
    expect(result).toMatchObject({ exitCode: 1, timedOut: false, stdout: "42\n", stderr: expect.stringContaining("deliberate") });
});

const RUNAWAY = "await new Promise((resolve) => setTimeout(resolve, 60_000));";

test("a runaway is killed at its timeout, and by a turn stopped before it was dispatched or while it runs", async () => {
    expect(await run(tree(), RUNAWAY, {}, { timeoutMs: 500 })).toMatchObject({ exitCode: undefined, timedOut: true });
    expect(await run(tree(), RUNAWAY, {}, { signal: AbortSignal.abort() })).toMatchObject({ exitCode: undefined, timedOut: false });
    const stop = new AbortController();
    const running = run(tree(), RUNAWAY, {}, { signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    expect(await running).toMatchObject({ exitCode: undefined, timedOut: false });
});
