import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFilterWorker } from "../filter-worker.mjs";
import { CACHE_MARKER } from "../cleaners.mjs";

const dirs: string[] = [];
const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "filter-worker-"));
    dirs.push(dir);
    return dir;
};

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const sendRequest = (socketPath: string, header: Record<string, unknown>, raw: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const socket = createConnection(socketPath);
        const chunks: Buffer[] = [];
        socket.once("error", reject);
        socket.once("connect", () => {
            const headBuf = Buffer.from(JSON.stringify(header), "utf8");
            const prefix = Buffer.allocUnsafe(4);
            prefix.writeUInt32BE(headBuf.length, 0);
            socket.write(prefix);
            socket.write(headBuf);
            socket.end(Buffer.from(raw, "utf8"));
        });
        socket.on("data", (chunk: Buffer) => chunks.push(chunk));
        socket.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });

test("filter-worker serves requests with per-invocation env, secrets, repeat cache, and stats ledger", async () => {
    const root = tempDir();
    const socketPath = join(root, "filter.sock");
    const worker = startFilterWorker(socketPath, { idleMs: 60_000 });
    await worker.listen();
    try {
        expect(statSync(socketPath).mode & 0o777).toBe(0o600);

        const logsDir = join(root, "logs");
        const terminals = join(logsDir, "terminals");
        const authDir = join(root, "auth");
        mkdirSync(authDir, { recursive: true });
        writeFileSync(join(authDir, "sandbox-secrets.json"), JSON.stringify({ API_SECRET: "super-secret-token-value-1234" }));

        const noise = Array.from({ length: 40 }, (_, i) => `Progress: resolved ${i}, reused ${i}, downloaded 0, added 0`);
        const raw = `${[...noise, "leaked super-secret-token-value-1234", "done in 2s"].join("\n")}\n`;
        const out = await sendRequest(
            socketPath,
            {
                command: "pnpm install",
                exitCode: "0",
                durationS: "2",
                logPath: join(terminals, "agent-w1-%1.log"),
                pipeline: "",
                agentId: "",
                cwd: root,
                env: {
                    INTENTIC_TERMINAL_LOGS_DIR: terminals,
                    INTENTIC_TURN_OWNER: "conv-worker-1",
                    AGENT_AUTH_DIR: authDir,
                },
            },
            raw,
        );
        expect(out).not.toContain("Progress: resolved");
        expect(out).not.toContain("super-secret-token-value-1234");
        expect(out).toContain("{{secret:API_SECRET}}");
        expect(out).toContain("done in 2s");
        expect(out).toContain("42 lines filtered to 2");

        // Second request with a different per-invocation INTENTIC_CLEANERS disables pnpm cleaning.
        const rawNoPnpm = await sendRequest(
            socketPath,
            {
                command: "pnpm install",
                exitCode: "0",
                durationS: "2",
                logPath: join(terminals, "agent-w1-%2.log"),
                pipeline: "",
                agentId: "",
                cwd: root,
                env: {
                    INTENTIC_TERMINAL_LOGS_DIR: terminals,
                    INTENTIC_OUTPUT_CLEANERS: "-pnpm,-cap,-dedup,-templates",
                    AGENT_AUTH_DIR: authDir,
                },
            },
            raw,
        );
        expect(rawNoPnpm).toContain("Progress: resolved 0");
        expect(rawNoPnpm).toContain("{{secret:API_SECRET}}");

        // Repeat cache across separate requests in the same session.
        const body = `${Array.from({ length: 40 }, (_, i) => `distinct line number ${i} with enough bytes to pass cache floor`).join("\n")}\n`;
        const first = await sendRequest(
            socketPath,
            {
                command: "cat file.txt",
                exitCode: "0",
                durationS: "0",
                logPath: join(terminals, "agent-w2-%1.log"),
                pipeline: "",
                agentId: "",
                cwd: root,
                env: { INTENTIC_TERMINAL_LOGS_DIR: terminals },
            },
            body,
        );
        const second = await sendRequest(
            socketPath,
            {
                command: "cat file.txt",
                exitCode: "0",
                durationS: "0",
                logPath: join(terminals, "agent-w2-%2.log"),
                pipeline: "",
                agentId: "",
                cwd: root,
                env: { INTENTIC_TERMINAL_LOGS_DIR: terminals },
            },
            body,
        );
        expect(first).toBe(body);
        expect(second).toContain(CACHE_MARKER);

        const statsLines = readFileSync(join(logsDir, "filter-stats.jsonl"), "utf8").trim().split("\n");
        expect(statsLines).toHaveLength(4);
    } finally {
        worker.close();
    }
});

test("INTENTIC_FILTER_WORKER=0 disables spawning the warm worker from the CLI", () => {
    const root = tempDir();
    const filter = fileURLToPath(new URL("../agent-output-filter.mjs", import.meta.url));
    const uid = process.getuid?.() ?? 0;
    const sock = join(root, `intentic-filter-${String(uid)}.sock`);
    const ran = spawnSync("node", [filter, "echo hi", "0", "0"], {
        input: "hi\n",
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "", TMPDIR: root, INTENTIC_FILTER_WORKER: "0" },
    });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("hi\n");
    expect(existsSync(sock)).toBe(false);
});
