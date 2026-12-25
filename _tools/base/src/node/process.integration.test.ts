import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clipText, execBounded, ProcessError, runBounded, runBoundedBytes, runBoundedSync, runBoundedSyncBytes, textCollector } from "./process.js";

// Real processes under /bin/sh: the guarantees are about process groups and pipes, which no fake can stand in for.

// Running, as opposed to gone or a zombie. A killed grandchild is reparented to PID 1, and in a CI job's container that is
// `tail -f /dev/null`, which never reaps: the dead process stays in the table, answering signal 0, until the job ends.
const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
    } catch {
        return false;
    }
    // Linux's /proc/<pid>/stat: "<pid> (<comm>) <state> ...". Without /proc there is no zombie to tell apart this way.
    if (!existsSync("/proc/self/stat")) {
        return true;
    }
    const stat = existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, "utf8") : "";
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    // Gone between the signal and the read, or a zombie: not running either way.
    return state !== "" && state !== "Z";
};

const pidIn = (file: string): number => Number(readFileSync(file, "utf8").trim());
const freshFile = (): string => join(mkdtempSync(join(tmpdir(), "process-")), "pid");

// Outlasts the hang detector, so a call that waits for it out rather than ending it fails there.
const LONG = 600;

describe.each([
    ["runBounded", runBounded],
    ["runBoundedSync", async (...[command, args, options]: Parameters<typeof runBoundedSync>) => runBoundedSync(command, args, options)],
])("%s", (name, run) => {
    it("answers a command's exit code and both streams, and feeds stdin", async () => {
        const result = await run("/bin/sh", ["-c", "cat; echo err >&2; exit 3"], { input: "fed\n", timeoutMs: 10_000 });
        expect(result).toMatchObject({ exitCode: 3, timedOut: false, aborted: false, lingering: false, stdout: { text: "fed\n" }, stderr: { text: "err\n" } });
    });

    it("reports a missing binary in the result rather than throwing", async () => {
        const result = await run("/no/such/binary-anywhere", [], { timeoutMs: 10_000 });
        expect(result).toMatchObject({ exitCode: null, spawnError: { code: "ENOENT" } });
    });

    it("kills the whole process group at the deadline, grandchildren included", async () => {
        const pid = freshFile();
        const result = await run("/bin/sh", ["-c", `sleep ${LONG} & echo $! > ${pid}; wait`], { timeoutMs: 300, killGraceMs: 100 });
        expect(result).toMatchObject({ timedOut: true, lingering: false });
        expect(alive(pidIn(pid))).toBe(false);
    });

    it("does not wait for a grandchild that holds the pipe after the command itself exited", async () => {
        const pid = freshFile();
        // Synchronously only the deadline can end the wait, and it takes the grandchild with it.
        const sync = name === "runBoundedSync";
        const result = await run("/bin/sh", ["-c", `sleep ${LONG} & echo $! > ${pid}; echo done`], { timeoutMs: sync ? 500 : LONG * 1000, killGraceMs: 100 });
        expect(result).toMatchObject({ exitCode: 0, timedOut: sync, lingering: true, stdout: { text: "done\n" } });
        expect(alive(pidIn(pid))).toBe(!sync);
        if (!sync) {
            process.kill(pidIn(pid), "SIGKILL");
        }
    });

    it("keeps the head and tail of output past its cap and counts the middle", async () => {
        const result = await run("/bin/sh", ["-c", "printf 'a%.0s' $(seq 1 50); printf 'b%.0s' $(seq 1 50)"], { timeoutMs: 10_000, maxOutput: 20 });
        expect(result.stdout).toEqual({ text: `aaaaaaaaaa\n… [80 characters cut] …\nbbbbbbbbbb`, dropped: 80 });
    });
});

test("both byte variants keep stdout up to the limit and count the rest", async () => {
    const options = { timeoutMs: 10_000, maxStdoutBytes: 4 };
    const kept = { bytes: Buffer.from("abcd"), dropped: 2 };
    expect((await runBoundedBytes("/bin/sh", ["-c", "printf 'abcdef'"], options)).stdout).toEqual(kept);
    expect(runBoundedSyncBytes("/bin/sh", ["-c", "printf 'abcdef'"], options).stdout).toEqual(kept);
});

describe("stopping", () => {
    it("reports a command that heeds SIGTERM as stopped without waiting out the grace", async () => {
        const result = await runBounded("/bin/sh", ["-c", `sleep ${LONG}`], { timeoutMs: 100, killGraceMs: LONG * 1000 });
        expect(result).toMatchObject({ timedOut: true, exitCode: null, exitSignal: "SIGTERM" });
    });

    it("stops on the caller's abort, and never starts a command whose signal is already aborted", async () => {
        const controller = new AbortController();
        const running = runBounded("/bin/sh", ["-c", `sleep ${LONG}`], { signal: controller.signal, onSpawn: () => controller.abort() });
        expect(await running).toMatchObject({ aborted: true, timedOut: false, exitCode: null });

        const marker = freshFile();
        expect(await runBounded("/bin/sh", ["-c", `touch ${marker}`], { signal: controller.signal })).toMatchObject({ aborted: true });
        expect(existsSync(marker)).toBe(false);
    });

    // What `sudo` or `pkexec` runs is root's: signalling it answers EPERM, which once ended the whole agent.
    it("ends a command it may not signal by the end of its stdin", async () => {
        const { kill } = process;
        process.kill = (pid, signal) => {
            if (pid < 0 && signal !== 0) {
                throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
            }
            return kill.call(process, pid, signal);
        };
        try {
            const abort = new AbortController();
            const running = runBounded("/bin/sh", ["-c", "echo up; read -r _; echo told; exit 7"], {
                signal: abort.signal,
                stopsOnEof: true,
                onSpawn: (child) => child.stdout?.once("data", () => abort.abort()),
            });
            expect(await running).toMatchObject({ aborted: true, exitCode: 7, stdout: { text: "up\ntold\n" } });
        } finally {
            process.kill = kill;
        }
    });
});

test("a collected stream is cut as the whole text would be, however it arrives, with split characters whole", () => {
    const text = `start €${"x".repeat(200)}€ end`;
    const sink = textCollector(20);
    for (const byte of Buffer.from(text)) {
        sink.write(Buffer.from([byte]));
    }
    expect(sink.end()).toEqual(clipText(text, 20));
    expect(clipText(text, 20)).toEqual({ text: `start €xxx\n… [${text.length - 20} characters cut] …\nxxxxx€ end`, dropped: text.length - 20 });
    expect(clipText("short", 10)).toEqual({ text: "short", dropped: 0 });
});

test("execBounded answers a success and throws execFile's shape for a failure", async () => {
    expect(await execBounded("/bin/sh", ["-c", "echo hi"])).toEqual({ stdout: "hi\n", stderr: "" });
    const failure: unknown = await execBounded("/bin/sh", ["-c", "echo nope >&2; exit 2"]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProcessError);
    expect(failure).toMatchObject({ code: 2, stderr: "nope\n", killed: false });
    await expect(execBounded("/no/such/binary-anywhere", [])).rejects.toMatchObject({ code: "ENOENT" });
});
