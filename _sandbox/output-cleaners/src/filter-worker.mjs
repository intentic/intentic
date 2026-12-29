#!/usr/bin/env node
// Persistent warm Unix-socket worker for agent-output-filter. Cold-starting Node.js + 19 ESM modules costs ~120 ms on
// every short Bash command; keeping one warm worker per UID/TMPDIR handles each request in ~1–2 ms with 100% parity
// (per-invocation env, cwd, secret stores, repeat cache, filter-stats ledger, test outcomes, search probes).
//
// Wire protocol over AF_UNIX stream socket (one request/response per connection):
//   Request:  uint32be headerLen | UTF-8 JSON header | raw output bytes (remaining bytes until client half-closes FIN)
//   Response: UTF-8 filtered output bytes (until server closes connection)
//
// Idle-exits after 10 minutes without traffic. Fails open on any error (caller falls back to direct CLI).
import { chmodSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { filterRun } from "./agent-output-filter.mjs";
import { cacheKeyOf, parseCleaners, secretValues, sessionKeyFromLog } from "./cleaners.mjs";
import { OUTCOMES_DIR } from "./test-outcomes.mjs";

const IDLE_EXIT_MS = 10 * 60_000;
const MAX_HEADER_BYTES = 256 * 1024;
const MAX_RAW_BYTES = 128 * 1024 * 1024;

const asString = (value, fallback = "") => (value === undefined || value === null ? fallback : String(value));

const isAddrInUse = (error) => error instanceof Error && "code" in error && error.code === "EADDRINUSE";

export const workerSocketPath = (env = process.env) => {
    const base = env.TMPDIR !== undefined && env.TMPDIR !== "" ? env.TMPDIR : tmpdir();
    const uid = process.getuid?.() ?? 0;
    return join(base, `intentic-filter-${String(uid)}.sock`);
};

// Evaluates one filter request using the caller's own env and cwd rather than the long-lived worker's ambient state.
export const handleFilterRequest = (header, raw) => {
    const env = header?.env !== undefined && header?.env !== null && !Array.isArray(header.env) ? header.env : {};
    const command = asString(header?.command);
    const exitCode = asString(header?.exitCode, "0");
    const durationS = asString(header?.durationS, "0");
    const logPath = asString(header?.logPath);
    const pipeline = asString(header?.pipeline);
    const agentId = asString(header?.agentId);
    const rawCwd = asString(header?.cwd);
    const cwd = rawCwd !== "" ? rawCwd : process.cwd();

    let values = [];
    try {
        values = secretValues(env);
    } catch {
        values = [];
    }

    const terminalsDir = env.INTENTIC_TERMINAL_LOGS_DIR;
    const logsDir = terminalsDir !== undefined && terminalsDir !== "" ? join(terminalsDir, "..") : undefined;
    const rawOutputDir = env.INTENTIC_RAW_OUTPUT_DIR !== undefined && env.INTENTIC_RAW_OUTPUT_DIR !== "" ? env.INTENTIC_RAW_OUTPUT_DIR : undefined;
    const outputCacheDir = env.INTENTIC_OUTPUT_CACHE_DIR !== undefined && env.INTENTIC_OUTPUT_CACHE_DIR !== "" ? env.INTENTIC_OUTPUT_CACHE_DIR : undefined;
    const filterStatsPath = env.INTENTIC_FILTER_STATS !== undefined && env.INTENTIC_FILTER_STATS !== "" ? env.INTENTIC_FILTER_STATS : undefined;
    const outcomes =
        env.INTENTIC_TEST_OUTCOMES === "0"
            ? undefined
            : {
                  dir: terminalsDir === undefined || terminalsDir === "" ? undefined : join(terminalsDir, "..", OUTCOMES_DIR),
                  cwd,
                  by: env.INTENTIC_TURN_OWNER,
              };

    const prevPath = process.env.PATH;
    const prevHome = process.env.HOME;
    if (env.PATH !== undefined && env.PATH !== null) {
        process.env.PATH = String(env.PATH);
    }
    if (env.HOME !== undefined && env.HOME !== null) {
        process.env.HOME = String(env.HOME);
    }
    try {
        const cleanersSpec = env.INTENTIC_OUTPUT_CLEANERS ?? env.INTENTIC_CLEANERS;
        const { out } = filterRun(raw, {
            command,
            exitCode,
            durationS,
            pipeline,
            enabled: parseCleaners(cleanersSpec),
            holdout: Number(env.INTENTIC_OUTPUT_HOLDOUT ?? "0"),
            logsDir,
            rawOutputDir,
            outputCacheDir,
            filterStatsPath,
            runName: logPath === "" ? undefined : basename(logPath),
            sessionKey: cacheKeyOf(sessionKeyFromLog(logPath), agentId),
            conversationId: env.INTENTIC_TURN_OWNER,
            values,
            outcomes,
            cwd,
        });
        return out;
    } finally {
        if (prevPath === undefined) {
            delete process.env.PATH;
        } else {
            process.env.PATH = prevPath;
        }
        if (prevHome === undefined) {
            delete process.env.HOME;
        } else {
            process.env.HOME = prevHome;
        }
    }
};

export const startFilterWorker = (socketPath = workerSocketPath(), { idleMs = IDLE_EXIT_MS } = {}) => {
    let timer;
    let active = 0;
    let closed = false;

    const armIdle = () => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        if (idleMs > 0 && active === 0 && !closed) {
            timer = setTimeout(() => {
                close();
            }, idleMs);
            timer.unref();
        }
    };

    const server = createServer((socket) => {
        active += 1;
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        const chunks = [];
        let total = 0;
        let failed = false;

        socket.on("data", (chunk) => {
            total += chunk.length;
            if (total > MAX_RAW_BYTES + MAX_HEADER_BYTES) {
                failed = true;
                socket.destroy();
                return;
            }
            chunks.push(chunk);
        });

        socket.on("end", () => {
            if (failed) {
                return;
            }
            try {
                const buf = Buffer.concat(chunks, total);
                if (buf.length < 4) {
                    socket.destroy();
                    return;
                }
                const headerLen = buf.readUInt32BE(0);
                if (headerLen === 0 || headerLen > MAX_HEADER_BYTES || 4 + headerLen > buf.length) {
                    socket.destroy();
                    return;
                }
                const header = JSON.parse(buf.subarray(4, 4 + headerLen).toString("utf8"));
                const raw = buf.subarray(4 + headerLen).toString("utf8");
                const out = handleFilterRequest(header, raw);
                socket.end(out, "utf8");
            } catch {
                socket.destroy();
            }
        });

        socket.on("error", () => {
            failed = true;
        });

        socket.on("close", () => {
            active -= 1;
            armIdle();
        });
    });

    const close = () => {
        if (closed) {
            return;
        }
        closed = true;
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        server.close(() => {
            try {
                unlinkSync(socketPath);
            } catch {
                // Already removed or replaced by a newer worker.
            }
        });
    };

    const probeAlive = () =>
        new Promise((resolve) => {
            const client = createConnection(socketPath);
            let done = false;
            const finish = (alive) => {
                if (!done) {
                    done = true;
                    client.destroy();
                    resolve(alive);
                }
            };
            client.setTimeout(500, () => finish(false));
            client.once("connect", () => finish(true));
            client.once("error", () => finish(false));
        });

    const listenOnce = () =>
        new Promise((resolve, reject) => {
            const prevUmask = process.umask(0o177);
            const restore = () => {
                process.umask(prevUmask);
            };
            const onError = (error) => {
                restore();
                reject(error);
            };
            server.once("error", onError);
            server.listen(socketPath, () => {
                server.off("error", onError);
                restore();
                try {
                    chmodSync(socketPath, 0o600);
                } catch {
                    // Best-effort; umask 0177 already created it mode 0600.
                }
                armIdle();
                resolve();
            });
        });

    return {
        server,
        socketPath,
        listen: async () => {
            try {
                await listenOnce();
            } catch (error) {
                if (!isAddrInUse(error)) {
                    throw error;
                }
                if (await probeAlive()) {
                    throw error;
                }
                try {
                    unlinkSync(socketPath);
                } catch {
                    // Another worker unlinked or replaced it.
                }
                await listenOnce();
            }
        },
        close,
    };
};

const runCli = async () => {
    const idx = process.argv.indexOf("--socket");
    const socketPath = idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : workerSocketPath();
    const idleIdx = process.argv.indexOf("--idle-ms");
    const idleMs = idleIdx !== -1 && process.argv[idleIdx + 1] ? Number(process.argv[idleIdx + 1]) : IDLE_EXIT_MS;
    const worker = startFilterWorker(socketPath, { idleMs: Number.isFinite(idleMs) && idleMs >= 0 ? idleMs : IDLE_EXIT_MS });

    const shutdown = () => {
        worker.close();
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);

    try {
        await worker.listen();
    } catch (error) {
        if (isAddrInUse(error)) {
            process.exit(0);
        }
        process.exit(1);
    }
};

if (process.argv[1]?.endsWith("filter-worker") || process.argv[1]?.endsWith("filter-worker.mjs")) {
    await runCli();
}
