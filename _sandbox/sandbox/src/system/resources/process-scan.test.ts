import { ATTRIBUTION_ENV, DAEMON_GEN_ENV, DETACHED_ENV, ownerOf, WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { classifyProcess, countedAs, createProcessScanner, parseAuxv, programOf, recentJobProcess, recentJobRunner, runnerDirOf } from "./process-scan.js";

// One process as /proc shows it. Group, session and start time are the pid's own unless a row names another.
interface Row {
    readonly pid: number;
    readonly ppid?: number;
    readonly pgrp?: number;
    readonly session?: number;
    readonly comm: string;
    readonly cmdline?: string;
    readonly environ?: string;
    // A start time of its own is a pid the kernel handed out again.
    readonly start?: number;
}

// A /proc a test stages and changes, read by a scanner of its own.
const stage = (rows: readonly Row[], options?: { readonly remember: boolean }) => {
    const texts: Record<string, string> = {};
    let pids: number[] = [];
    const show = (shown: readonly Row[]): void => {
        for (const path of Object.keys(texts)) {
            delete texts[path];
        }
        pids = shown.map(({ pid }) => pid);
        for (const { pid, ppid = 1, pgrp = pid, session = pid, comm, cmdline = `${comm}\0`, environ = "", start = pid } of shown) {
            texts[`/proc/${pid}/stat`] = `${pid} (${comm}) S ${ppid} ${pgrp} ${session} ${"0 ".repeat(15)}${start} 0 0`;
            texts[`/proc/${pid}/cmdline`] = cmdline;
            texts[`/proc/${pid}/environ`] = environ;
        }
    };
    show(rows);
    const scan = createProcessScanner({ listPids: async () => pids, readText: async (path) => texts[path] }, options);
    // Each process's answer by pid.
    const by = async <T>(read: (entry: Awaited<ReturnType<typeof scan>>[number]) => T) => Object.fromEntries((await scan()).map((entry) => [entry.pid, read(entry)]));
    return { scan, by, show, texts };
};

describe("what a process is", () => {
    test("the owner is read out of a NUL-separated environ and ignores every other variable", () => {
        expect(ownerOf(["PATH=/usr/bin", `${WORKLOAD_ENV}=conv-1`, "HOME=/root", ""].join("\0"))).toBe("conv-1");
        expect(ownerOf("PATH=/usr/bin\0")).toBeUndefined();
    });

    // A check the daemon ran for a conversation carries its name for the count alone, in a variable no CLI reads as the
    // turn; a turn's own stamp wins where both are set (a check a turn's shell started).
    test("a daemon-run check is counted as the conversation it names, and a turn's own stamp wins", () => {
        expect(ownerOf(["PATH=/usr/bin", `${ATTRIBUTION_ENV}=conv-2`, ""].join("\0"))).toBe("conv-2");
        expect(ownerOf([`${ATTRIBUTION_ENV}=conv-2`, `${WORKLOAD_ENV}=conv-1`, ""].join("\0"))).toBe("conv-1");
    });

    test.each([
        ["node /opt/typescript-language-server --stdio", "languageServer"],
        ["node /opt/node_modules/@intentic/lsp/dist/cli.js diag /work/src/a.ts", "languageServer"],
        // Serving the protocol it is a language server; the same binary run once over a project is a typecheck.
        ["/opt/node_modules/@typescript/native-preview-linux-x64/lib/tsgo --lsp --stdio", "languageServer"],
        ["/opt/node_modules/@typescript/native-preview-linux-x64/lib/tsgo --noEmit -p tsconfig.json", "toolchain"],
        ["MainThread node ./node_modules/typescript/lib/tsc.js --lsp --stdio", "languageServer"],
        ["MainThread node ./node_modules/typescript/lib/tsc.js --build", "toolchain"],
        // The fan-out, as its members read from /proc: pnpm's `+`/`@` path encoding, a vitest fork, a heap-sized vue-tsc.
        [
            "MainThread /usr/local/bin/node /work/intentic/node_modules/.pnpm/vitest@4.0.9_@types+node@24.1.0/node_modules/vitest/dist/workers/forks.js",
            "toolchain",
        ],
        ["MainThread node --max-old-space-size=4096 ./node_modules/vue-tsc/bin/vue-tsc.js --noEmit -p tsconfig.app.json", "toolchain"],
        ["MainThread /usr/local/bin/node /usr/local/share/pnpm/pnpm.cjs verify:turn", "toolchain"],
        ["MainThread node /work/intentic/_site/demo/node_modules/vite/bin/vite.js", "toolchain"],
        ["llama-server llama-server -m /work/.intentic/local/cache/models/Qwen3.5-2B-Q4_K_M.gguf --host 127.0.0.1", "localModel"],
        ["containerd-shim /usr/bin/containerd-shim-runc-v2 -namespace moby", "container"],
        ["node /opt/@playwright/mcp/cli.js", "browser"],
        ["/usr/bin/chromium --headless", "browser"],
        // What builds a browser names it in every path, and is a compiler all the same.
        ["clang++ ../../third_party/llvm-build/bin/clang++ -c ../../chrome/browser/ui/browser.cc", "other"],
        ["rustc /usr/local/bin/rustc --crate-name net /work/chromium/src/net/lib.rs", "toolchain"],
        ["/usr/local/bin/codex app-server", "agentRuntime"],
        ["git-fork-broker --socket /run/git.sock", "git"],
        ["cli-proxy-api --port 8317", "translator"],
        ["node extension-backend-host.js", "extension"],
        ["node /opt/sandbox/dist/extensions/backend/threads/backend-threads-main.js", "extension"],
        ["tmux: server", "terminal"],
        ["cargo /usr/local/cargo/bin/cargo build --release", "toolchain"],
        ["rust-analyzer rust-analyzer", "languageServer"],
        ["cc cc test.c", "other"],
        ["node dist/main.js", "other"],
    ] as const)("classifies %s as %s", (command, role) => {
        expect(classifyProcess(command)).toBe(role);
    });

    test("a nested container's process is the container's whatever it runs, by the cgroup it sits in", () => {
        const nested = "0::/docker/bbf2a98871409a5a18ce9cf5f8bd958cec0d0a76164292f04bea9b6341a238d1";
        expect(classifyProcess("nginx nginx: worker process", nested)).toBe("container");
        expect(classifyProcess("postgres postgres: checkpointer", nested)).toBe("container");
        // The sandbox's own processes sit at the root of their namespace and keep their own roles.
        expect(classifyProcess("nginx nginx: worker process", "0::/")).toBe("other");
        expect(classifyProcess("MainThread node /opt/vitest/dist/workers/forks.js", "0::/")).toBe("toolchain");
    });

    test.each([
        ["cargo /usr/local/cargo/bin/cargo build", "cargo"],
        ["MainThread node ./node_modules/vue-tsc/bin/vue-tsc.js --noEmit", "vue-tsc"],
        ["MainThread node /x/.pnpm/vitest@4.0.9/node_modules/vitest/dist/workers/forks.js", "vitest"],
        ["MainThread node /work/intentic/_site/demo/node_modules/vite/bin/vite.js", "vite"],
        [
            "claude /history/engines/claude/versions/0.3.278/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude --output-format stream-json",
            "claude",
        ],
        ["chrome /opt/google/chrome/google-chrome --headless", "chrome"],
        ["containerd-shim /usr/bin/containerd-shim-runc-v2", "containerd"],
        ["MainThread /usr/local/bin/node /opt/sandbox/dist/main.js", "node"],
        // `node_modules` is not the program node: `_` closes nothing.
        ["docservice /var/www/onlyoffice/documentserver/server/DocService/docservice", undefined],
    ] as const)("labels %s as %s", (command, program) => {
        expect(programOf(command)).toBe(program);
    });
});

describe("procfs units", () => {
    test("page size and clock rate come from the auxiliary vector, in either byte order", () => {
        const auxv = (littleEndian: boolean, pairs: readonly (readonly [number, number])[]): Buffer => {
            const buffer = Buffer.alloc(pairs.length * 16);
            const write = (value: number, offset: number): number =>
                littleEndian ? buffer.writeBigUInt64LE(BigInt(value), offset) : buffer.writeBigUInt64BE(BigInt(value), offset);
            pairs.forEach(([key, value], index) => {
                write(key, index * 16);
                write(value, index * 16 + 8);
            });
            return buffer;
        };
        expect(
            parseAuxv(
                auxv(true, [
                    [33, 5],
                    [6, 16_384],
                    [17, 250],
                    [0, 0],
                ]),
                true,
            ),
        ).toEqual({ pageBytes: 16_384, ticksPerSecond: 250 });
        expect(
            parseAuxv(
                auxv(false, [
                    [6, 65_536],
                    [17, 100],
                    [0, 0],
                ]),
                false,
            ),
        ).toEqual({ pageBytes: 65_536, ticksPerSecond: 100 });
        // A vector that names neither falls back to what every shipped platform uses, rather than to a zero divisor.
        expect(parseAuxv(Buffer.alloc(0), true)).toEqual({ pageBytes: 4096, ticksPerSecond: 100 });
    });
});

test("native compilers and linkers count as toolchain only beneath a Rust process in the same scan", async () => {
    const { by, texts } = stage(
        ([
            [1, 0, "cargo"], [2, 1, "cc"], [3, 2, "collect2"], [4, 3, "ld"], [5, 1, "game-server"],
            [6, 0, "cc"], [7, 6, "ld"], [8, 99, "cc"], [9, 10, "cc"], [10, 9, "ld"],
        ] as const).map(([pid, ppid, comm]) => ({ pid, ppid, comm })),
    );
    expect(await by(({ role }) => role)).toEqual({
        1: "toolchain", 2: "toolchain", 3: "toolchain", 4: "toolchain", 5: "other", 6: "other", 7: "other", 8: "other", 9: "other", 10: "other",
    });
    // Cached identities do not retain a role inherited from a parent that has since disappeared.
    delete texts["/proc/1/stat"];
    expect(await by(({ role }) => role)).toMatchObject({ 2: "other", 3: "other", 4: "other" });
});

// Chromium writes its children's titles over their environment, so the stamp they inherited is gone: 4 GB of agents'
// browsers read as nobody's (2026-12-21).
test("a process that lost its stamps counts as the work of the ancestor that has them, and is still not owned by it", async () => {
    const gen = `${DAEMON_GEN_ENV}=g1`;
    const { by } = stage([
        // An agent's browser: its main process stamped, its zygote and renderer wiped.
        { pid: 10, comm: "chrome", environ: `${gen}\0${WORKLOAD_ENV}=conv-1\0` },
        { pid: 11, ppid: 10, comm: "chrome", environ: "\0\0\0" },
        { pid: 12, ppid: 11, comm: "chrome", environ: "=1 --lang=en-US\0\0" },
        // A person's login window: the sandbox's own work, and so is what it lost the stamp of.
        { pid: 20, comm: "chrome", environ: `${gen}\0${DETACHED_ENV}=login-browser\0` },
        { pid: 21, ppid: 20, comm: "chrome", environ: "\0\0" },
        // The tmux server a conversation's shell started: a terminal in it kept the daemon's stamp and names no owner.
        { pid: 30, comm: "tmux: server", environ: `${gen}\0${WORKLOAD_ENV}=conv-1\0` },
        { pid: 31, ppid: 30, comm: "bash", environ: `${gen}\0` },
        { pid: 32, ppid: 31, comm: "vim", environ: "\0" },
        // Nothing the daemon started.
        { pid: 40, comm: "sshd", environ: "\0" },
        { pid: 41, ppid: 40, comm: "bash", environ: "HOME=/root\0" },
    ]);
    const conversation = { owner: "conv-1" };
    const login = { detached: "login-browser" } as const;
    expect(await by(countedAs)).toEqual({ 10: conversation, 11: conversation, 12: conversation, 20: login, 21: login, 30: conversation, 31: {}, 32: {}, 40: {}, 41: {} });
    // What ends processes reads the stamp each one carries, so these stay unowned to it.
    expect(await by(({ owner }) => owner)).toMatchObject({ 10: "conv-1", 11: undefined, 12: undefined, 30: "conv-1", 31: undefined });
});

/* WHICH JOB A PROCESS IS PART OF (2026-11-05): a game client a background job started grew to 17.6 GB, and the minute
   log had nothing tying it to the job. */
describe("a process's background job", () => {
    const JOB = "/tmp/intentic-run-job-6f1c2d4e-0b7a-4e1f-9d2c-5a8b3c7e9f10";
    const FILED = "/tmp/intentic-run-Ab12Cd34";
    const job = { jobId: JOB.slice(-36), dir: JOB };
    const runner = (pid: number, dir: string): Row => ({ pid, comm: "bash", cmdline: `bash\0${dir}/runner\0` });

    test("a runner is only tmux-run's own `bash <capture dir>/runner`, never a command that names one", () => {
        expect(runnerDirOf(`bash\0${JOB}/runner\0`)).toBe(JOB);
        expect(runnerDirOf(`bash\0${FILED}/runner\0`)).toBe(FILED);
        expect(runnerDirOf(`cat\0${JOB}/runner\0`)).toBeUndefined();
        expect(runnerDirOf(`bash\0${JOB}/cmd\0`)).toBeUndefined();
        expect(runnerDirOf(`bash\0/tmp/elsewhere/runner\0`)).toBeUndefined();
    });

    test("everything in the runner's session is its job's, through a reparenting and a group of its own, and nothing outside it is", async () => {
        const { by } = stage([
            runner(500, JOB),
            { pid: 501, ppid: 500, pgrp: 500, session: 500, comm: "bash" },
            // The game client, reparented to init once its launcher exited, and in a process group of its own.
            { pid: 502, session: 500, comm: "integra" },
            // A process netd would name by its group alone: its session is not a runner's, its group is.
            { pid: 503, pgrp: 500, session: 77, comm: "helper" },
            { pid: 600, comm: "node" },
        ]);
        expect(await by(({ jobId }) => jobId)).toEqual({ 500: job.jobId, 501: job.jobId, 502: job.jobId, 503: job.jobId, 600: undefined });
    });

    // (2026-11-25) Every agent command's processes, job or not, by the runner leading their session, and which of them
    // the queue already covers: what the unqueued peaks (queue/unqueued-peaks.ts) sum.
    test("every process in a runner's session names its run dir, and one under the queue says so", async () => {
        const { by } = stage([
            runner(700, FILED),
            { pid: 702, ppid: 700, session: 700, comm: "cargo", environ: "INTENTIC_HEAVY_HELD=cargo-build\0" },
            { pid: 704, ppid: 703, session: 700, comm: "worker" },
            { pid: 703, ppid: 702, session: 700, comm: "rustc", environ: "INTENTIC_QUEUE_SLOT=/tmp/intentic-queue/cargo/slot.1\0" },
            { pid: 600, comm: "node" },
        ]);
        expect(await by(({ runDir, queued }) => [runDir, queued])).toEqual({
            700: [FILED, undefined],
            702: [FILED, true],
            703: [FILED, true],
            704: [FILED, true],
            600: [undefined, undefined],
        });
    });

    test("a foreground call is a job only once it was filed as one, by the id its job file names", async () => {
        const { by, texts } = stage([runner(700, FILED), { pid: 701, ppid: 700, session: 700, comm: "vite" }]);
        expect(await by(({ jobId }) => jobId)).toEqual({ 700: undefined, 701: undefined });
        texts[`${FILED}/job.json`] = JSON.stringify({ id: "filed-job-1", conversationId: "c" });
        expect(await by(({ jobId }) => jobId)).toEqual({ 700: "filed-job-1", 701: "filed-job-1" });
    });

    test("the argv is kept for a kill's record, cut to 300 characters, and the shared scan alone remembers runners", async () => {
        const rows = [runner(800, JOB), { pid: 801, ppid: 800, session: 800, comm: "integra", cmdline: `./integra\0${"x".repeat(400)}\0` }];
        expect((await stage(rows).by(({ argv }) => argv))[801]).toBe(`./integra ${"x".repeat(290)}`);
        expect([recentJobRunner(800), recentJobProcess(801)]).toEqual([undefined, undefined]);
        await stage(rows, { remember: true }).scan();
        // Each of the job's processes by its own pid too, for a kill that names it by pid and a group of its own.
        expect([recentJobRunner(800), recentJobProcess(801), recentJobRunner(801)]).toEqual([job, job, undefined]);
        expect(recentJobProcess(801, 801)).toEqual(job);
        expect(recentJobProcess(801, 999)).toBeUndefined();
    });

    // A kill is told after the fact, so a job's pids are remembered once they are gone; but a pid the kernel hands out
    // again names a stranger, whose kill would otherwise be marked on the old job's ending and told to its conversation.
    test("a remembered pid outlives its process, and is forgotten once a scan sees it reused outside any job", async () => {
        const proc = stage([runner(900, JOB), { pid: 901, ppid: 900, session: 900, comm: "integra" }], { remember: true });
        const remembered = async (rows?: readonly Row[]) => {
            if (rows !== undefined) {
                proc.show(rows);
            }
            await proc.scan();
            return [recentJobRunner(900), recentJobProcess(901)];
        };
        expect(await remembered()).toEqual([job, job]);
        // The same process, by its start time, leaving the job's session (setsid): still the job's, which started it.
        expect(await remembered([runner(900, JOB), { pid: 901, comm: "integra" }])).toEqual([job, job]);
        // Both gone: still remembered, for the kill that is told after them.
        expect(await remembered([{ pid: 600, comm: "node" }])).toEqual([job, job]);
        // Both pids handed out again, to processes that started later and are in no job.
        expect(await remembered([{ pid: 900, comm: "sshd", start: 5_000 }, { pid: 901, ppid: 900, comm: "node", start: 5_001 }])).toEqual([undefined, undefined]);
    });
});

test("queued coverage follows a scrubbed child through reparenting, but not a reused pid", async () => {
    const root = { pid: 100, comm: "build", environ: "INTENTIC_QUEUE_SLOT=1\0" };
    const child = { pid: 110, comm: "worker", ppid: root.pid };
    const { by, show } = stage([root, child]);
    const prices = () => by((entry) => entry.queued === true);
    expect(await prices()).toEqual({ 100: true, 110: true });
    show([root, { ...child, ppid: 1 }, { pid: 120, ppid: 110, comm: "linker" }]);
    expect(await prices()).toEqual({ 100: true, 110: true, 120: true });
    show([root, { ...child, ppid: 1, start: 999 }]);
    expect(await prices()).toEqual({ 100: true, 110: false });
});
