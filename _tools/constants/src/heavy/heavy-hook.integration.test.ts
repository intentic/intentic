import { execFile, type ExecFileException } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { requires } from "@intentic/testing/requires";
import { repoRoot } from "../node.mjs";
import { mergeHeavyRules } from "./heavy-rules.cjs";

/* Real processes started the way an agent's command starts them: a node program under the hook, a native one behind its
   wrapper. queue-run and offload-run are stand-ins that record what they were handed, so the assertions are about the
   handover, not about locks. */

const run = promisify(execFile);
const HOOK = join(import.meta.dirname, "heavy-hook.cjs");
const EXEC = join(import.meta.dirname, "heavy-exec.cjs");
const LAUNCH = join(import.meta.dirname, "heavy-launch.cjs");
const SHIMS = join(repoRoot(import.meta.url), "_sandbox/sandbox/bin/heavy-shims");

const inherited = Number((await readFile("/proc/self/oom_score_adj", "utf8").catch(() => "0")).trim());
// A class above anything this runner inherited, so a rank that landed reads as itself.
const KLASS = { oomScoreAdj: 999, nice: 19, lowIo: false };
const kernel = requires(
    process.platform === "linux" && inherited < KLASS.oomScoreAdj,
    `Linux, with this process ranked below the class under test (it inherited oom_score_adj ${String(inherited)})`,
);

let dir: string;
let slot: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "heavy-hook-"));
    slot = join(dir, "heavy", "slot.1");
    await mkdir(join(dir, "heavy"));
    await mkdir(join(dir, "bin"));
    await mkdir(join(dir, "shims"));
    await writeFile(join(dir, "report.cjs"), REPORT);
    // Holds the slot's lock for as long as what it runs, through the `timeout` it leaves above it, as queue-run does.
    await script("queue-run", `printf '%s\\n' "$@" > '${dir}/queued'\nexec 9>>'${slot}'\nflock 9\nwhile [ "$1" != "--" ]; do shift; done; shift\nINTENTIC_QUEUE_SLOT='${slot}' exec timeout 60 "$@"`);
    await script("offload-run", `printf '%s\\n' "$@" > '${dir}/offloaded'`);
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

// Says what it was started as: its arguments, rank and niceness, what covers it, and whether the slot is free.
const REPORT = `const { appendFileSync, readFileSync } = require("node:fs");
const stat = readFileSync("/proc/self/stat", "utf8");
const { INTENTIC_HEAVY_HELD: held = null, INTENTIC_QUEUE_SLOT: slot = null, CARGO_BUILD_JOBS: jobs = null } = process.env;
const free = require("node:child_process").spawnSync("flock", ["-n", process.env.SLOT, "true"]).status === 0;
appendFileSync(process.env.CALLS, JSON.stringify({ argv: process.argv.slice(2), oom: Number(readFileSync("/proc/self/oom_score_adj", "utf8")), nice: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[16]), held, queued: slot !== null, free, jobs }) + "\\n");
if (process.env.FAIL_ON !== undefined && process.argv.includes(process.env.FAIL_ON)) process.exit(42);
`;

const script = async (path: string, body: string): Promise<string> => {
    await writeFile(join(dir, path), `#!/usr/bin/env bash\n${body}\n`);
    await chmod(join(dir, path), 0o755);
    return join(dir, path);
};

interface Call {
    readonly argv: string[];
    readonly oom: number;
    readonly nice: number;
    readonly held: string | null;
    readonly queued: boolean;
    readonly free: boolean;
    readonly jobs: string | null;
}
interface Ran {
    readonly code: number;
    readonly stderr: string;
    readonly calls: Call[];
    // What queue-run was handed: its own flags, and the command after `--`.
    readonly flags: string[];
    readonly command: string[];
    readonly offloaded: string[];
}

const start = async (file: string, args: readonly string[], { env = {}, spec = {} }: { env?: Record<string, string>; spec?: Record<string, unknown> } = {}): Promise<Ran> => {
    const { INTENTIC_QUEUE_SLOT: _slot, INTENTIC_HEAVY_HELD: _held, NODE_OPTIONS: _options, CARGO_BUILD_JOBS: _jobs, RUST_TEST_THREADS: _threads, ...own } = process.env;
    const heavy = { rules: mergeHeavyRules(), queue: true, queueRun: join(dir, "queue-run"), offloadRun: join(dir, "offload-run"), klass: KLASS, ...spec };
    const { code, stderr } = await run(file, args, {
        cwd: dir,
        env: {
            ...own,
            // Without a sandbox's own wrappers, which would fall through to these ones and back.
            PATH: [join(dir, "shims"), join(dir, "bin"), ...(own["PATH"] ?? "").split(delimiter).filter((entry) => !entry.includes("heavy-shims"))].join(delimiter),
            // The launcher asks the daemon for free memory: never this sandbox's own.
            INTENTIC_ROOM_SOCKET: "/nonexistent/room.sock",
            INTENTIC_HEAVY_EXEC: EXEC,
            INTENTIC_HEAVY: JSON.stringify(heavy),
            CALLS: join(dir, "calls"),
            SLOT: slot,
            ...env,
        },
    }).then(
        (done) => ({ code: 0, stderr: done.stderr }),
        // SAFETY: promisified execFile rejects with its callback's ExecFileException, its output beside it.
        (error: unknown) => ({ code: Number((error as ExecFileException).code), stderr: String((error as ExecFileException).stderr) }),
    );
    const lines = async (name: string) => (await readFile(join(dir, name), "utf8").catch(() => "")).split("\n").slice(0, -1);
    const queued = await lines("queued");
    const at = queued.indexOf("--");
    // SAFETY: only REPORT above writes these lines.
    const calls = (await lines("calls")).map((line) => JSON.parse(line) as Call);
    return { code, stderr, calls, flags: queued.slice(0, at), command: queued.slice(at + 1), offloaded: await lines("offloaded") };
};

// A package publishing one bin of its own name, run by node itself (bun ignores NODE_OPTIONS).
const published = async (name: string, args: readonly string[], options: Parameters<typeof start>[2] = {}): Promise<Ran> => {
    const root = join(dir, "node_modules", name);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ name, bin: { [name]: "cli.cjs" } }));
    await copyFile(join(dir, "report.cjs"), join(root, "cli.cjs"));
    return start("node", [join(root, "cli.cjs"), ...args], { ...options, env: { NODE_OPTIONS: `--require ${HOOK}`, ...options.env } });
};

// A native program behind the wrapper the image puts first on PATH; the repository keeps those without the bit.
const wrapped = async (name: string, args: readonly string[], options: Parameters<typeof start>[2] = {}, shim = name): Promise<Ran> => {
    await copyFile(join(SHIMS, shim), join(dir, "shims", name));
    await chmod(join(dir, "shims", name), 0o755);
    if (name !== "timeout") {
        await script(join("bin", name), `exec node '${dir}/report.cjs' "$@"`);
    }
    return start(join(dir, "shims", name), args, options);
};

const CLASSED = { oom: KLASS.oomScoreAdj, nice: KLASS.nice };
const UNTOUCHED = { oom: inherited, held: null, queued: false };
const flagsOf = (pool: string, limit: number, onDeadline: string, label: string): string[] =>
    `--pool ${pool} --limit ${limit} --wait 900 --memory-gate 120 --max-hold 1800 --on-deadline ${onDeadline} --label ${label}`.split(" ");

describe.skipIf(!kernel.runs)(kernel.title("a node program under the hook"), () => {
    test("a heavy one is named by its package, classed before it runs, and handed to queue-run with its own argv", async () => {
        const ran = await published("vitest", ["run", "src"]);
        expect(ran.calls).toEqual([{ argv: ["run", "src"], ...CLASSED, held: "vitest", queued: true, free: false, jobs: null }]);
        expect(ran.flags).toEqual([...flagsOf("tests", 4, "run", "vitest"), "--size", "targeted"]);
        expect(ran.command.slice(-3)).toEqual([join(dir, "node_modules/vitest/cli.cjs"), "run", "src"]);
    });

    test("with the queue off it is still classed, and runs in place", async () => {
        expect((await published("vitest", ["run"], { spec: { queue: false } })).calls).toMatchObject([{ ...CLASSED, held: "vitest", queued: false }]);
    });

    test("a program no rule names runs untouched, and so does one its parent's slot already covers", async () => {
        expect((await published("prettier", ["--write", "vitest.config.ts"])).calls).toMatchObject([UNTOUCHED]);
        const covered = await published("vitest", [], { env: { INTENTIC_HEAVY_HELD: "package-script" } });
        expect(covered.calls.at(-1)).toMatchObject({ ...UNTOUCHED, held: "package-script" });
    });

    test("under a heavy slot the editor's typecheck still takes its own lane, and never waits on that lane from inside it", async () => {
        const args = ["--noEmit", "-p", "tsconfig.app.json"];
        const inside = await published("vue-tsc", args, { env: { INTENTIC_QUEUE_SLOT: join(dir, "vue-typecheck", "slot.1") } });
        expect(inside.flags).toEqual([]);
        const nested = await published("vue-tsc", args, { env: { INTENTIC_HEAVY_HELD: "package-script" } });
        expect(nested.flags).toEqual([...flagsOf("vue-typecheck", 1, "skip", "editor-typecheck"), "--size", "editor-typecheck"]);
    });

    test("a kind the owner sends to a runner goes to offload-run, with the queue for here; INTENTIC_OFFLOAD=0 keeps one here", async () => {
        const spec = { offload: { vitest: "runner-omen" } };
        const kept = await published("vitest", ["run"], { spec, env: { INTENTIC_OFFLOAD: "0" } });
        expect(kept).toMatchObject({ offloaded: [], calls: [{ held: "vitest", queued: true }] });
        const here = `${join(dir, "queue-run")} ${flagsOf("heavy", 2, "run", "vitest").join(" ")} -- `;
        const sent = await published("vitest", ["run"], { spec });
        expect(sent.offloaded).toEqual(["--to", "runner-omen", "--label", "vitest", "--here", here, "--", "npx", "--no-install", "vitest", "run"]);
    });
});

describe.skipIf(!kernel.runs)(kernel.title("a native program behind its wrapper"), () => {
    test("is judged by its own name and arguments, then becomes the real program found past the wrappers", async () => {
        const ran = await wrapped("bun", ["--version"], {}, "pnpm");
        expect(ran.calls).toMatchObject([{ argv: ["--version"], ...UNTOUCHED }]);
        const heavy = await start(join(dir, "shims", "bun"), ["test", "x y.test.ts"]);
        expect(heavy.calls.at(-1)).toMatchObject({ argv: ["test", "x y.test.ts"], ...CLASSED, held: "package-script", queued: true });
        expect(heavy.command).toEqual([join(dir, "bin/bun"), "test", "x y.test.ts"]);
    });

    // A limit an agent puts on its command is for the command: it once ran out while the command stood in the queue.
    test("timeout queues as the command it bounds, so its limit starts only after the turn, and still ends the command", async () => {
        await wrapped("pnpm", []);
        const args = ["-k", "5", "60", "pnpm", "--filter", "web", "test"];
        const ran = await wrapped("timeout", args);
        expect(ran.calls.at(-1)).toMatchObject({ argv: args.slice(4), held: "package-script", queued: true });
        expect(ran.flags).toEqual(flagsOf("heavy", 2, "run", "package-script"));
        expect(ran.command.slice(1)).toEqual(args);
        await script("bin/pnpm", "exec sleep 60");
        expect((await wrapped("timeout", ["0.1", "pnpm", "why"])).code).toBe(124);
    });

    test("a bounded command the owner sends to a runner is left for the command itself to send, under its limit", async () => {
        await wrapped("pnpm", []);
        const ran = await wrapped("timeout", ["60", "pnpm", "test"], { spec: { offload: { "package-script": "runner-omen" } } });
        expect(ran.offloaded.slice(-3)).toEqual(["--", "pnpm", "test"]);
    });
});

describe.skipIf(!kernel.runs)(kernel.title("cargo run behind its wrapper"), () => {
    const JOBS = expect.stringMatching(/^[1-9]\d*$/u);

    test("queues its build, then starts the original run holding no slot, so a server never blocks the queue", async () => {
        const args = ["+nightly", "run", "--release", "--bin", "web server", "--", "--watch", "$(literal)"];
        // Built here even when ordinary builds go to a runner: the run needs its artifacts.
        const ran = await wrapped("cargo", args, { spec: { offload: { cargo: "runner" } } });
        expect(ran.calls).toMatchObject([
            { argv: ["+nightly", "build", "--release", "--bin", "web server"], held: "cargo", queued: true, free: false, jobs: JOBS },
            { argv: args, ...UNTOUCHED, free: true, jobs: null },
        ]);
        expect(ran.flags).toEqual([...flagsOf("heavy", 2, "run", "cargo"), "--size", "cargo-build"]);
        expect(ran.command.slice(1, 9)).toEqual([LAUNCH, "--parallel", "cargo", "--slots", "2", "--label", "cargo", "--"]);
    });

    test("a -j of the agent's own is left as it is, read past a limit too", async () => {
        await wrapped("cargo", ["build", "-j", "3"]);
        const ran = await wrapped("timeout", ["60", "cargo", "build", "-j", "3"]);
        expect(ran.calls).toMatchObject([{ held: "cargo", jobs: null }, { held: "cargo", jobs: null }]);
    });

    test("a failed build returns its code and never starts the program", async () => {
        const ran = await wrapped("cargo", ["run", "--bin", "server"], { env: { FAIL_ON: "build" } });
        expect(ran).toMatchObject({ code: 42, calls: [{ argv: ["build", "--bin", "server"] }] });
    });

    test("one that cannot be translated safely runs unchanged", async () => {
        const ran = await wrapped("cargo", ["run", "--future-option"]);
        expect(ran.calls).toMatchObject([{ argv: ["run", "--future-option"], ...UNTOUCHED }]);
    });
});

// A project's own heavy script, declared in its `.intentic/heavy.json`, takes the queue whatever starts it.
describe.skipIf(!kernel.runs)(kernel.title("a project's declared script"), () => {
    const capture = { id: "capture", scripts: ["scripts/capture.py"], memory: "6G", exclusive: true };
    const python = async (args: readonly string[], klass: object = capture) => {
        await mkdir(join(dir, "shims/interpreters"), { recursive: true });
        return wrapped("python3", args, { env: { INTENTIC_HEAVY_WORDS: "capture.py" }, spec: { rules: mergeHeavyRules({}, [{ ...capture, ...klass }]) } }, "interpreters/python3");
    };

    test("queues in its class's own pool, alone, at its declared price, and says so", async () => {
        const args = ["./scripts/capture.py", "--frames", "600"];
        const ran = await python(args);
        expect(ran.calls).toMatchObject([{ argv: args, held: "capture", queued: true }]);
        expect(ran.flags).toEqual([...flagsOf("capture", 1, "run", "capture"), "--exclusive", "--size", "6144m"]);
        expect(ran.command).toEqual([join(dir, "bin/python3"), ...args]);
        expect(ran.stderr).toContain("[heavy] capture: a heavy command this project declares (.intentic/heavy.json, scripts/capture.py)");
    });

    // A quiet class waits for a calm machine before the gate, holding nothing (queue-run --calm-launcher).
    test("a quiet class hands queue-run the launcher that judges calm before the gate, and runs through it after", async () => {
        // The launch itself, which would wait for this machine's cores, is not the point here.
        await script("queue-run", `printf '%s\\n' "$@" > '${dir}/queued'`);
        const ran = await python(["./scripts/capture.py"], { quiet: true });
        expect(ran.flags).toContain("--exclusive");
        expect(ran.flags.slice(-2)).toEqual(["--calm-launcher", LAUNCH]);
        expect(ran.command.slice(1, 3)).toEqual([LAUNCH, "--quiet"]);
    });

    test("an inline script, or a file no class names, is the real interpreter at once", async () => {
        await python(["-c", "import scripts.capture"]);
        expect((await python(["tools/capture.py"])).calls).toMatchObject([UNTOUCHED, UNTOUCHED]);
    });

    test("a node script is matched by the file node runs", async () => {
        const rules = mergeHeavyRules({}, [{ id: "render", scripts: ["scripts/render.cjs"] }]);
        const file = join(dir, "scripts/render.cjs");
        await mkdir(dirname(file));
        await copyFile(join(dir, "report.cjs"), file);
        const ran = await start("node", [file, "--all"], { env: { NODE_OPTIONS: `--require ${HOOK}` }, spec: { rules } });
        expect(ran.calls).toMatchObject([{ argv: ["--all"], held: "render", queued: true }]);
    });
});
