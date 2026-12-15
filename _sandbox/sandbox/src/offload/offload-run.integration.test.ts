import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OFFLOAD_REF_PREFIX, type RunnerCommand } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { OffloadFrame } from "@intentic/sandbox-contract/schemas/offload";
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
// Every "can a runner take it" question the stand-in daemon was asked, its query read into an object.
const targets: Array<Record<string, string>> = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

// The daemon's two routes: `ready` decides the first, and the second relays runner-command's frames as SSE.
const daemon = async (root: string, ready: boolean): Promise<{ readonly port: number; readonly asked: RunnerCommand[] }> => {
    const runner = createRunnerCommands({ offloadRoot: mkdtempSync(join(tmpdir(), "offload-run-runner-")), gitUrl: () => root, gitEnv: process.env, queue: async (line) => line });
    const asked: RunnerCommand[] = [];
    const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
            void (async () => {
                if (req.method === "GET" && req.url?.startsWith("/offload/runners/") === true) {
                    const url = new URL(req.url, "http://daemon");
                    targets.push({ runner: decodeURIComponent(url.pathname.split("/").at(-1) ?? ""), ...Object.fromEntries(url.searchParams) });
                    res.writeHead(200, { "content-type": "application/json" });
                    res.end(JSON.stringify(ready ? { runner: "r1", name: "omen", ready } : { runner: "r1", name: "omen", ready, why: "omen is offline" }));
                    return;
                }
                // Only offload-run's own POST is a run: anything else on this port (a port watcher's `GET /` finds every new
                // listener) is not, and parsing its empty body failed the suite now and then.
                if (req.method !== "POST" || req.url !== "/offload/runs") {
                    res.writeHead(404).end();
                    return;
                }
                const input = JSON.parse(body) as RunnerCommand;
                asked.push(input);
                res.writeHead(200, { "content-type": "text/event-stream" });
                for await (const frame of runner.run(input)) {
                    res.write(`event: message\ndata: ${JSON.stringify(frame satisfies OffloadFrame)}\n\n`);
                }
                res.end();
            })();
        });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { port: (server.address() as AddressInfo).port, asked };
};

// A daemon whose runner has every tree busy: the run waits there until offload-run's stop reaches it, and then ends as a
// line that never started (ran: false), which offload-run otherwise runs here.
const stalledDaemon = async (): Promise<number> => {
    let cancelled: () => void = () => undefined;
    const cancel = new Promise<void>((resolve) => {
        cancelled = resolve;
    });
    const said = (res: ServerResponse, frame: OffloadFrame): void => void res.write(`event: message\ndata: ${JSON.stringify(frame)}\n\n`);
    const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        if (req.method === "GET" && req.url?.startsWith("/offload/runners/") === true) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ runner: "r1", name: "omen", ready: true }));
            return;
        }
        if (req.url?.endsWith("/cancel") === true) {
            cancelled();
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
            return;
        }
        if (req.method !== "POST" || req.url !== "/offload/runs") {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        said(res, { kind: "status", text: "every offload tree of root is busy; waiting for one" });
        await cancel;
        said(res, { kind: "exit", code: 143, ran: false, failure: "stopped before it started", files: {} });
        res.end();
    };
    const server = createServer((req, res) => {
        req.resume();
        req.on("end", () => void answer(req, res));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port answers address() with an AddressInfo, never a pipe's string or null.
    return (server.address() as AddressInfo).port;
};

const offloadRun = (cwd: string, port: number, args: readonly string[], env: Record<string, string> = {}) =>
    new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>((resolve) => {
        const token = join(mkdtempSync(join(tmpdir(), "offload-run-token-")), "agent.token");
        writeFileSync(token, "test-token\n");
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [OFFLOAD_RUN, ...args], {
            cwd,
            // Under no agent's line (this suite may itself run under one): only --env travels.
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: token, WORKSPACE_ROOT: cwd, INTENTIC_AGENT_SESSION: "", ...env },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });

// The same, started from an agent's line as the sandbox runs one: a shell stamped with its session, the command a child
// of it, with `line` (which names offload-run as "$OFFLOAD") setting what it sets.
const offloadRunUnderAgent = (cwd: string, port: number, line: string) =>
    new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>((resolve) => {
        const token = join(mkdtempSync(join(tmpdir(), "offload-run-token-")), "agent.token");
        writeFileSync(token, "test-token\n");
        const child = spawn("bash", ["-c", `${line}; exit $?`], {
            cwd,
            env: {
                ...process.env,
                SANDBOX_PORT: String(port),
                INTENTIC_AGENT_TOKEN_PATH: token,
                WORKSPACE_ROOT: cwd,
                INTENTIC_AGENT_SESSION: `offload-test-${String(port)}`,
                OFFLOAD: OFFLOAD_RUN,
                NODE: process.execPath.endsWith("bun") ? "node" : process.execPath,
            },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });

describe("offload-run", () => {
    test("is the command itself to its caller: output, exit code, the files it changed and the report it wrote", async () => {
        const root = repo();
        const { port, asked } = await daemon(root, true);
        const report = join(mkdtempSync(join(tmpdir(), "offload-run-report-")), "report.json");
        const ran = await offloadRun(
            root,
            port,
            ["--to", "r1", "--label", "bun-test", "--env", "GREETING", "--export", "REPORT", "--", "bash", "-c", 'cat a.txt; echo "$GREETING"; echo fixed > a.txt; echo \'{"failures":[]}\' > "$REPORT"; exit 4'],
            { GREETING: "hello from here", REPORT: report },
        );
        expect(ran.code).toBe(4);
        expect(ran.stdout).toBe("edited here, not committed\nhello from here\n");
        expect(ran.stderr).toContain("running on omen");
        expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("fixed\n");
        expect(readFileSync(report, "utf8")).toBe('{"failures":[]}\n');
        expect(asked[0]).toMatchObject({ repo: "root", cwd: "", label: "bun-test", env: { GREETING: "hello from here" }, exports: ["REPORT"] });
        // The snapshot's ref is gone once the run ends.
        expect(git(root, "for-each-ref", OFFLOAD_REF_PREFIX)).toBe("");
    });

    test("runs the line here, behind the queue it was handed, when the runner cannot take it", async () => {
        const root = repo();
        const { port, asked } = await daemon(root, false);
        const marker = join(root, "ran-here");
        const ran = await offloadRun(root, port, ["--to", "r1", "--here", `touch ${marker} && `, "--", "bash", "-c", "echo local; exit 3"]);
        expect(ran.code).toBe(3);
        expect(ran.stdout).toBe("local\n");
        expect(ran.stderr).toContain("omen is offline; running it here");
        expect(existsSync(marker)).toBe(true);
        expect(asked).toEqual([]);
    });

    test("stopped before its line started there, ends stopped and runs nothing here either", async () => {
        const root = repo();
        const port = await stalledDaemon();
        const token = join(mkdtempSync(join(tmpdir(), "offload-run-token-")), "agent.token");
        writeFileSync(token, "test-token\n");
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [OFFLOAD_RUN, "--to", "r1", "--", "bash", "-c", "touch ran-here"], {
            cwd: root,
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: token, WORKSPACE_ROOT: root, INTENTIC_AGENT_SESSION: "" },
        });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
            // Once: a second stop is offload-run's "stop now", which exits without waiting for the runner's answer.
            if (!child.killed && stderr.includes("waiting for one")) {
                child.kill("SIGTERM");
            }
        });
        const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
        expect(stderr).toContain("not run here either");
        expect(code).toBe(143);
        expect(existsSync(join(root, "ran-here"))).toBe(false);
    });

    test("brings back what it was asked for whole: an ignored binary in the repository and a directory under /tmp", async () => {
        const root = repo();
        writeFileSync(join(root, ".gitignore"), "target/\n");
        const frames = mkdtempSync(join(tmpdir(), "offload-run-frames-"));
        const { port, asked } = await daemon(root, true);
        const ran = await offloadRun(root, port, [
            "--to",
            "r1",
            "--out",
            "target/debug/app",
            "--out",
            frames,
            "--",
            "bash",
            "-c",
            `mkdir -p target/debug ${frames} && printf '#!/bin/sh\\necho built\\n' > target/debug/app && chmod 755 target/debug/app && echo frame > ${frames}/1.png`,
        ]);
        expect(ran.code).toBe(0);
        expect(execFileSync(join(root, "target/debug/app"), { encoding: "utf8" })).toBe("built\n");
        expect(readFileSync(join(frames, "1.png"), "utf8")).toBe("frame\n");
        expect(ran.stderr).toContain("brought back 2 output files");
        expect(asked[0]?.outputs).toEqual(["target/debug/app", frames]);

        // Asked again with the same results already here: said, not sent.
        const again = await offloadRun(root, port, ["--to", "r1", "--out", "target/debug/app", "--", "bash", "-c", "mkdir -p target/debug && printf '#!/bin/sh\\necho built\\n' > target/debug/app && chmod 755 target/debug/app"]);
        expect(again.code).toBe(0);
        expect(Object.keys(asked[1]?.have ?? {})).toEqual(["target/debug/app"]);
        expect(again.stderr).toContain("1 already here unchanged");
    });

    // The shinobi-society audit (2026-11-17): `FRAMES_WRITE=/tmp/frames-base cargo test …` went to a runner without its
    // variable, and the traces it was to write would have landed in the runner's /tmp anyway.
    test("carries what the agent's own line set, and runs here when what it set names this machine's files", async () => {
        const root = repo();
        const { port, asked } = await daemon(root, true);
        const before = asked.length;
        const carried = await offloadRunUnderAgent(root, port, `FRAMES_WRITE=fists "$NODE" "$OFFLOAD" --to r1 --label cargo -- bash -c 'echo "frames: $FRAMES_WRITE"'`);
        expect(carried.stdout).toBe("frames: fists\n");
        expect(carried.stderr).toContain("running on omen");
        expect(carried.stderr).toContain("that ran on omen, not here (exit 0)");
        expect(asked[before]?.env).toEqual({ FRAMES_WRITE: "fists" });

        const local = await offloadRunUnderAgent(root, port, `FRAMES_WRITE=/tmp/frames-base "$NODE" "$OFFLOAD" --to r1 --label cargo -- bash -c 'echo "frames: $FRAMES_WRITE"'`);
        expect(local.stdout).toBe("frames: /tmp/frames-base\n");
        expect(local.stderr).toContain("it names /tmp/frames-base, a path on this machine that omen's copy of this tree does not have; running it here");
        expect(asked).toHaveLength(before + 1);
    });

    test("runs here, saying why, when an --out could never come back", async () => {
        const root = repo();
        const { port, asked } = await daemon(root, true);
        const ran = await offloadRun(root, port, ["--to", "r1", "--out", "/etc/elsewhere", "--", "bash", "-c", "echo local"]);
        expect(ran.stdout).toBe("local\n");
        expect(ran.stderr).toContain("neither inside this repository nor under /tmp");
        expect(asked).toEqual([]);
    });

    test("as remote-run, asks for any machine eagerly with what the command needs, and runs it here as typed when none can", async () => {
        const root = repo();
        const { port, asked } = await daemon(root, false);
        const ran = await offloadRun(root, port, ["--remote-run", "--needs", "mem=12G,gpu", "--", "bash", "-c", "echo here; exit 5"]);
        expect(ran.code).toBe(5);
        expect(ran.stdout).toBe("here\n");
        expect(asked).toEqual([]);
        expect(targets.at(-1)).toMatchObject({ runner: "auto", memoryMb: "12288", gpu: "true", eager: "true", label: "remote-run" });
    });
});
