import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OFFLOAD_REF_PREFIX, type RunnerCommand } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { OffloadFrame } from "@intentic/sandbox-contract/schemas/offload";
import { createTreePool } from "../runners/offload/offload-trees.js";
import { createRunnerCommands } from "../runners/runner-command.js";

// bin/offload-run end to end, against a stand-in daemon that answers the two /offload routes the way offload.routes.ts
// does and runs the line through the real runner side (runner-command.ts), fetching the snapshot straight from this
// repo's own git dir. What is proven: to its caller the command is the command itself (output, exit code, the files it
// changed, the report it wrote), and a runner that cannot take it sends the line back to run here.

const OFFLOAD_RUN = join(import.meta.dir, "../../bin/offload-run");
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const repo = (): string => {
    const root = mkdtempSync(join(tmpdir(), "offload-run-repo-"));
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    writeFileSync(join(root, "a.txt"), "committed\n");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "one");
    writeFileSync(join(root, "a.txt"), "edited here, not committed\n");
    return root;
};

const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

interface Daemon {
    readonly port: number;
    // Every "can a runner take it" question, its query read into an object, and every run asked for.
    readonly targets: Record<string, string>[];
    readonly asked: RunnerCommand[];
}

// The daemon's routes: `why` names why the runner cannot take the line, and `frames` answers a run, relayed as SSE.
// Anything else on this port is not a run: a port watcher's `GET /` finds every new listener.
const daemon = async (frames: (input: RunnerCommand, cancelled: Promise<void>) => AsyncIterable<OffloadFrame> | undefined, why?: string): Promise<Daemon> => {
    const targets: Daemon["targets"] = [];
    const asked: RunnerCommand[] = [];
    let cancel: () => void = () => undefined;
    const cancelled = new Promise<void>((resolve) => {
        cancel = resolve;
    });
    const json = (res: ServerResponse, body: unknown): void => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    const answer = async (req: IncomingMessage, res: ServerResponse, body: string): Promise<void> => {
        const url = new URL(req.url ?? "/", "http://daemon");
        if (req.method === "GET" && url.pathname.startsWith("/offload/runners/")) {
            targets.push({ runner: url.pathname.split("/").at(-1) ?? "", ...Object.fromEntries(url.searchParams) });
            json(res, { runner: "r1", name: "omen", ready: why === undefined, ...(why === undefined ? {} : { why }) });
        } else if (url.pathname.endsWith("/cancel")) {
            cancel();
            json(res, {});
        } else if (req.method === "POST" && url.pathname === "/offload/runs") {
            const input = JSON.parse(body) as RunnerCommand;
            asked.push(input);
            const stream = frames(input, cancelled);
            if (stream === undefined) {
                res.destroy();
                return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            for await (const frame of stream) {
                res.write(`event: message\ndata: ${JSON.stringify(frame)}\n\n`);
            }
            res.end();
        } else {
            res.writeHead(404).end();
        }
    };
    const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => void answer(req, res, body));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port answers address() with an AddressInfo, never a pipe's string or null.
    return { port: (server.address() as AddressInfo).port, targets, asked };
};

// The real runner side, fetching the snapshot straight from the repo's own git dir.
const runnerDaemon = (root: string, why?: string): Promise<Daemon> => {
    const trees = createTreePool(mkdtempSync(join(tmpdir(), "offload-run-runner-")), 1);
    const runner = createRunnerCommands({ gitUrl: () => root, gitEnv: process.env, queue: async (line) => line, trees });
    return daemon((input) => runner.run(input), why);
};

interface Ran {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

// Under no agent's line unless `env` says so: this suite may itself run under one.
const spawned = (cwd: string, port: number, [program, ...args]: readonly [string, ...string[]], env: Record<string, string> = {}, onStderr: (said: string, child: ChildProcess) => void = () => undefined) =>
    new Promise<Ran>((resolve) => {
        const token = join(mkdtempSync(join(tmpdir(), "offload-run-token-")), "agent.token");
        writeFileSync(token, "test-token\n");
        const child = spawn(program, args, {
            cwd,
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: token, WORKSPACE_ROOT: cwd, INTENTIC_AGENT_SESSION: "", ...env },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
            onStderr(stderr, child);
        });
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
const NODE = process.execPath.endsWith("bun") ? "node" : process.execPath;
const offloadRun = (cwd: string, port: number, args: readonly string[], env?: Record<string, string>, onStderr?: Parameters<typeof spawned>[4]) =>
    spawned(cwd, port, [NODE, OFFLOAD_RUN, ...args], env, onStderr);

// The same, as the sandbox runs an agent's line: a shell stamped with its session, the command a child of it, with
// `line` (which names offload-run as "$OFFLOAD") setting what it sets.
const offloadRunUnderAgent = (cwd: string, port: number, line: string) =>
    spawned(cwd, port, ["bash", "-c", `${line}; exit $?`], { INTENTIC_AGENT_SESSION: `offload-test-${String(port)}`, OFFLOAD: OFFLOAD_RUN, NODE });

test("the test runs a command made there join this sandbox's record, as the conversation that sent it", async () => {
    const root = repo();
    const { port } = await runnerDaemon(root);
    const logs = mkdtempSync(join(tmpdir(), "offload-run-logs-"));
    const line = JSON.stringify({ v: 1, at: Date.UTC(2026, 11, 31, 1, 30), repo: "the runner's name for it", files: {} });
    const ran = await offloadRun(
        root,
        port,
        ["--to", "r1", "--label", "bun-test", "--", "bash", "-c", `echo '${line.replace("'", "")}' >> "$SUITES_RECORD_FILE"`],
        {
            INTENTIC_TERMINAL_LOGS_DIR: join(logs, "terminals"),
            INTENTIC_TEST_OUTCOMES: "1",
            INTENTIC_TURN_OWNER: "fern-1a2b",
        },
    );
    expect(ran).toMatchObject({ code: 0 });
    const kept = readFileSync(join(logs, "test-results/2026-12-31T01.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((each) => JSON.parse(each) as unknown);
    expect(kept).toEqual([{ v: 1, at: Date.UTC(2026, 11, 31, 1, 30), repo: "root", by: "fern-1a2b", files: {} }]);
});

test("is the command itself to its caller: output, exit code, the files it changed and the report it wrote", async () => {
    const root = repo();
    const { port, asked } = await runnerDaemon(root);
    const report = join(mkdtempSync(join(tmpdir(), "offload-run-report-")), "report.json");
    const ran = await offloadRun(
        root,
        port,
        ["--to", "r1", "--label", "bun-test", "--env", "GREETING", "--export", "REPORT", "--", "bash", "-c", 'cat a.txt; echo "$GREETING"; echo fixed > a.txt; echo \'{"failures":[]}\' > "$REPORT"; exit 4'],
        { GREETING: "hello from here", REPORT: report },
    );
    expect(ran).toMatchObject({ code: 4, stdout: "edited here, not committed\nhello from here\n", stderr: expect.stringContaining("running on omen") });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("fixed\n");
    expect(readFileSync(report, "utf8")).toBe('{"failures":[]}\n');
    expect(asked[0]).toMatchObject({
        repo: "root",
        cwd: "",
        label: "bun-test",
        env: { GREETING: "hello from here" },
        exports: ["REPORT", "SUITES_RECORD_FILE"],
    });
    // The snapshot's ref is gone once the run ends.
    expect(git(root, "for-each-ref", OFFLOAD_REF_PREFIX)).toBe("");
});

// One second for the file, the index and the edit, as a fast writer leaves them; `trustctime` is what no test can set back.
test("the runner is given an edit of the same size made in the second the index was written", async () => {
    const root = repo();
    git(root, "config", "core.trustctime", "false");
    const second = 1_700_000_000;
    utimesSync(join(root, "a.txt"), second, second);
    git(root, "add", "a.txt");
    writeFileSync(join(root, "a.txt"), "EDITED here, not committed\n");
    for (const path of ["a.txt", ".git/index"]) {
        utimesSync(join(root, path), second, second);
    }
    const { port } = await runnerDaemon(root);
    expect(await offloadRun(root, port, ["--to", "r1", "--", "cat", "a.txt"])).toMatchObject({ code: 0, stdout: "EDITED here, not committed\n" });
});

// 2026-12-30: the runner got an empty folder where a submodule is, so a build that needs one failed there and nowhere said why.
test("has a submodule's files there as they are here, edits included, and brings back what it changed in one", async () => {
    const [root, lib, deep] = [repo(), repo(), repo()];
    const add = (into: string, from: string, path: string): void => {
        git(into, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from, path);
        git(into, "commit", "--quiet", "-am", path);
    };
    add(lib, deep, "deep");
    add(root, lib, "libs/lib");
    git(root, "-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init", "--recursive");
    const [inLib, inDeep] = [join(root, "libs/lib"), join(root, "libs/lib/deep")];
    git(inDeep, "config", "user.email", "t@example.com");
    git(inDeep, "config", "user.name", "t");
    writeFileSync(join(inDeep, "own.txt"), "a commit no server has\n");
    git(inDeep, "add", "-A");
    git(inDeep, "commit", "--quiet", "-m", "own");
    writeFileSync(join(inLib, "a.txt"), "edited in the submodule\n");
    const before = [git(root, "status", "--porcelain"), git(inLib, "status", "--porcelain")];

    const { port } = await runnerDaemon(root);
    const ran = await offloadRun(root, port, ["--to", "r1", "--", "bash", "-c", "cat libs/lib/a.txt libs/lib/deep/own.txt; echo built > libs/lib/deep/a.txt; echo new > libs/lib/new.txt"]);
    expect(ran).toMatchObject({ code: 0, stdout: "edited in the submodule\na commit no server has\n", stderr: expect.stringContaining("are changed here too") });
    expect(readFileSync(join(inDeep, "a.txt"), "utf8")).toBe("built\n");
    expect(readFileSync(join(inLib, "new.txt"), "utf8")).toBe("new\n");
    // The submodule is as much one as it was: the snapshot was of a copy of the index.
    expect(git(root, "status", "--porcelain")).toBe(before[0] ?? "");
    expect(git(inLib, "status", "--porcelain").split("\n")).toEqual([...(before[1] ?? "").split("\n"), "?? new.txt"]);
    expect(git(root, "ls-files", "-s", "libs/lib")).toStartWith("160000 ");
});

test.each<[string, string | undefined, readonly string[], string]>([
    ["the runner cannot take it", "omen is offline", [], "omen is offline; running it here"],
    ["an --out could never come back", undefined, ["--out", "/etc/elsewhere"], "neither inside this repository nor under /tmp"],
])("runs the line here, behind the queue it was handed, when %s", async (_when, why, args, says) => {
    const root = repo();
    const { port, asked } = await runnerDaemon(root, why);
    const ran = await offloadRun(root, port, ["--to", "r1", ...args, "--here", "echo queued && ", "--", "bash", "-c", "echo local; exit 3"]);
    expect(ran).toMatchObject({ code: 3, stdout: "queued\nlocal\n", stderr: expect.stringContaining(says) });
    expect(asked).toEqual([]);
});

test("a disconnect after dispatch, before the first response byte, leaves the result unknown", async () => {
    const root = repo();
    const { port, asked } = await daemon(() => undefined);
    const ran = await offloadRun(root, port, ["--to", "r1", "--", "touch", "ran-here"]);
    expect(asked).toHaveLength(1);
    expect(ran).toMatchObject({ code: 1, stderr: expect.stringContaining("not run again") });
    expect(existsSync(join(root, "ran-here"))).toBe(false);
});

test("a broken stream after remote output cannot replay the command locally", async () => {
    const root = repo();
    const { port } = await daemon(async function* () {
        yield { kind: "output", stream: "stdout", text: "already running\n" };
    });
    const ran = await offloadRun(root, port, ["--to", "r1", "--", "touch", "ran-here"]);
    expect(ran).toMatchObject({ code: 1, stdout: "already running\n", stderr: expect.stringContaining("not run again") });
    expect(existsSync(join(root, "ran-here"))).toBe(false);
    expect(git(root, "for-each-ref", OFFLOAD_REF_PREFIX)).toBe("");
});

test("an explicit refusal after a status still allows local fallback", async () => {
    const { port } = await daemon(async function* () {
        yield { kind: "status", text: "checking for room" };
        yield { kind: "refused", why: "no room" };
    });
    const ran = await offloadRun(repo(), port, ["--to", "r1", "--", "echo", "local"]);
    expect(ran).toMatchObject({ code: 0, stdout: "local\n", stderr: expect.stringContaining("no room") });
});

test("a missing remote result stays uncertain in the command's last line", async () => {
    const { port } = await daemon(async function* () {
        yield { kind: "exit", code: 1, ran: true, files: {}, failure: "The command may have run." };
    });
    const ran = await offloadRun(repo(), port, ["--to", "r1", "--", "echo", "local"]);
    expect(ran).toMatchObject({ code: 1, stdout: "" });
    expect(ran.stderr.trim().endsWith("The command may have run.")).toBe(true);
});

test("stopped before its line started there, ends stopped and runs nothing here either", async () => {
    const root = repo();
    // A runner whose every tree is busy: the run waits there until the stop reaches it, and ends as a line that never
    // started, which offload-run otherwise runs here.
    const { port } = await daemon(async function* (_input, cancelled) {
        yield { kind: "status", text: "every offload tree of root is busy; waiting for one" };
        await cancelled;
        yield { kind: "exit", code: 143, ran: false, failure: "stopped before it started", files: {} };
    });
    const ran = await offloadRun(root, port, ["--to", "r1", "--", "bash", "-c", "touch ran-here"], {}, (said, child) => {
        // Once: a second stop is offload-run's "stop now", which exits without waiting for the runner's answer.
        if (!child.killed && said.includes("waiting for one")) {
            child.kill("SIGTERM");
        }
    });
    expect(ran).toMatchObject({ code: 143, stderr: expect.stringContaining("not run here either") });
    expect(existsSync(join(root, "ran-here"))).toBe(false);
});

test("brings back what it was asked for whole, an ignored binary and a directory under /tmp, and nothing it already has", async () => {
    const root = repo();
    writeFileSync(join(root, ".gitignore"), "target/\n");
    const frames = mkdtempSync(join(tmpdir(), "offload-run-frames-"));
    const { port, asked } = await runnerDaemon(root);
    const build = "mkdir -p target/debug && printf '#!/bin/sh\\necho built\\n' > target/debug/app && chmod 755 target/debug/app";
    const ran = await offloadRun(root, port, ["--to", "r1", "--out", "target/debug/app", "--out", frames, "--", "bash", "-c", `${build} && mkdir -p ${frames} && echo frame > ${frames}/1.png`]);
    expect(ran).toMatchObject({ code: 0, stderr: expect.stringContaining("brought back 2 output files") });
    expect(execFileSync(join(root, "target/debug/app"), { encoding: "utf8" })).toBe("built\n");
    expect(readFileSync(join(frames, "1.png"), "utf8")).toBe("frame\n");
    expect(asked[0]?.outputs).toEqual(["target/debug/app", frames]);

    const again = await offloadRun(root, port, ["--to", "r1", "--out", "target/debug/app", "--", "bash", "-c", build]);
    expect(again).toMatchObject({ code: 0, stderr: expect.stringContaining("1 already here unchanged") });
    expect(Object.keys(asked[1]?.have ?? {})).toEqual(["target/debug/app"]);
});

// The shinobi-society audit (2026-11-17): `FRAMES_WRITE=/tmp/frames-base cargo test …` went to a runner without its
// variable, and the traces it was to write would have landed in the runner's /tmp anyway.
test("carries what the agent's own line set, and runs here when what it set names this machine's files", async () => {
    const root = repo();
    const { port, asked } = await runnerDaemon(root);
    const line = (frames: string): string => `FRAMES_WRITE=${frames} "$NODE" "$OFFLOAD" --to r1 --label cargo -- bash -c 'echo "frames: $FRAMES_WRITE"'`;
    const carried = await offloadRunUnderAgent(root, port, line("fists"));
    expect(carried).toMatchObject({ stdout: "frames: fists\n", stderr: expect.stringContaining("that ran on omen, not here (exit 0)") });
    expect(asked.map(({ env }) => env)).toEqual([{ FRAMES_WRITE: "fists" }]);

    const local = await offloadRunUnderAgent(root, port, line("/tmp/frames-base"));
    expect(local).toMatchObject({ stdout: "frames: /tmp/frames-base\n", stderr: expect.stringContaining("it names /tmp/frames-base, a path on this machine") });
    expect(asked).toHaveLength(1);
});

test("as remote-run, asks for any machine eagerly with what the command needs, and runs it here as typed when none can", async () => {
    const root = repo();
    const { port, asked, targets } = await runnerDaemon(root, "omen is offline");
    const ran = await offloadRun(root, port, ["--remote-run", "--needs", "mem=12G,gpu", "--", "bash", "-c", "echo here; exit 5"]);
    expect(ran).toMatchObject({ code: 5, stdout: "here\n" });
    expect(asked).toEqual([]);
    expect(targets.at(-1)).toMatchObject({ runner: "auto", memoryMb: "12288", gpu: "true", eager: "true", label: "remote-run" });
});
