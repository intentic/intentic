#!/usr/bin/env node
// PERSISTENT WARM WORKER for the per-edit hook (lint-edit.mjs).
//
// Each edit would otherwise cold-boot Node, load oxlint's native binding, parse its 1.1 MB of JS, load the anti-slop
// TypeScript plugin, and re-hash baseline inputs from disk. Under load that takes several seconds. Keeping one worker
// per checkout listening on a Unix domain socket amortizes all of that across edits, while keeping an in-memory HEAD
// baseline cache keyed by `(rel, headBlobSha, fingerprint)`.
//
// Protocol (NDJSON over a per-checkout Unix domain socket):
//   client -> worker: { file, checkout, fingerprint }\n
//   worker -> client: { code, stderr }\n   or   { stale: true }\n
//
// Requests are serialized one at a time because in-process.mjs captures native stdout on fd 1. When configs, plugins, or
// installed oxlint change (`fingerprint` mismatches the worker's own), the worker answers `{ stale: true }` and exits so
// the client falls back and spawns a fresh worker. After idle timeout, the worker unlinks its socket and exits cleanly.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cacheCompiles } from "../checks/lib/compile-cache.mjs";
import { PLUGINS_CONFIG, ROOT_CONFIG } from "./added.mjs";
import { runLintEdit } from "./lint-edit.mjs";

const DEFAULT_IDLE_MS = 10 * 60_000;
const MAX_LINE_BYTES = 1024 * 1024;
const HEAD_CACHE_MAX = 512;

// All files under `dir`, recursively; empty when `dir` does not exist or cannot be read.
const filesUnder = (dir) => {
    try {
        return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    } catch {
        return [];
    }
};

// Lightweight fingerprint of everything that affects what oxlint checks in `checkout`: root and plugin configs, every
// file under `_tools/oxlint/anti-slop`, the resolved install paths of `oxlint` and `@oxlint/plugins`, and the worker's
// own script files. Uses statSync/realpathSync only (~0.2-1ms) so every edit can verify freshness cheaply.
const statPart = (path, label) => {
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat === undefined ? `${label}:absent` : `${label}:${stat.mtimeMs}:${stat.size}`;
};

const realpathPart = (path, label) => {
    if (!existsSync(path)) {
        return `${label}:absent`;
    }
    try {
        return `${label}:${realpathSync(path)}`;
    } catch {
        return `${label}:unreadable`;
    }
};

/** Fast stat-based fingerprint of the configs, plugins, and oxlint install governing `checkout`. */
export const fingerprintOf = (checkout) => {
    const parts = [statPart(join(checkout, ROOT_CONFIG), ROOT_CONFIG), statPart(join(checkout, PLUGINS_CONFIG), PLUGINS_CONFIG)];
    const pluginDir = join(checkout, `_tools/oxlint/anti-slop`);
    if (existsSync(pluginDir)) {
        for (const file of filesUnder(pluginDir).toSorted()) {
            parts.push(statPart(file, `anti-slop/${relative(pluginDir, file)}`));
        }
    }
    for (const name of [`oxlint`, `@oxlint/plugins`]) {
        parts.push(realpathPart(join(checkout, `node_modules`, name), `pkg:${name}`));
    }
    return createHash(`sha256`).update(parts.join(`\n`)).digest(`hex`).slice(0, 24);
};

// Per-UID private directory under tmpdir so socket permissions are isolated to this user.
const socketDir = () => {
    const uid = process.getuid?.() ?? `user`;
    return join(tmpdir(), `intentic-oxlint-${uid}`);
};

/** Deterministic Unix socket path for `checkout` (realpath-hashed, under a per-UID 0700 directory). */
export const socketPathFor = (checkout) => {
    let real = checkout;
    try {
        real = realpathSync(checkout);
    } catch {
        real = resolve(checkout);
    }
    const hash = createHash(`sha256`).update(real).digest(`hex`).slice(0, 12);
    return join(socketDir(), `intentic-oxlint-${hash}.sock`);
};

const idleTimeoutMs = () => {
    const raw = process.env.INTENTIC_OXLINT_WORKER_IDLE_MS;
    if (raw === undefined || raw === ``) {
        return DEFAULT_IDLE_MS;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_MS;
};

const parseRequest = (line) => {
    try {
        const parsed = JSON.parse(line);
        if (parsed === null || Array.isArray(parsed)) {
            return undefined;
        }
        const { file, checkout, fingerprint } = parsed;
        if (String(file ?? ``) === `` || String(checkout ?? ``) === `` || String(fingerprint ?? ``) === ``) {
            return undefined;
        }
        return { file: String(file), checkout: String(checkout), fingerprint: String(fingerprint) };
    } catch {
        return undefined;
    }
};

// Bounded LRU-ish Map for in-memory HEAD baseline diagnostics, keyed by `(rel, headBlobSha, fingerprint)`.
const createHeadCache = () => {
    const entries = new Map();
    return {
        get: (key) => {
            if (!entries.has(key)) {
                return undefined;
            }
            const value = entries.get(key);
            entries.delete(key);
            entries.set(key, value);
            return value;
        },
        set: (key, value) => {
            entries.delete(key);
            entries.set(key, value);
            if (entries.size > HEAD_CACHE_MAX) {
                const oldest = entries.keys().next().value;
                if (oldest !== undefined) {
                    entries.delete(oldest);
                }
            }
        },
    };
};

// Start the persistent worker for one checkout. Only runs when invoked directly as a script.
const serve = async (checkoutArg) => {
    const checkout = realpathSync(checkoutArg);
    const sockDir = socketDir();
    mkdirSync(sockDir, { recursive: true, mode: 0o700 });
    // The name is guessable and tmpdir is shared: a folder or link another user put there first is not used.
    const held = lstatSync(sockDir);
    if (!held.isDirectory() || (process.getuid !== undefined && held.uid !== process.getuid())) {
        process.exit(1);
    }
    try {
        chmodSync(sockDir, 0o700);
    } catch {
        // best-effort when directory already exists
    }
    const sockPath = socketPathFor(checkout);
    const expectedFingerprint = fingerprintOf(checkout);
    const idleMs = idleTimeoutMs();
    const headCache = createHeadCache();

    // Remove any stale socket file before binding. If another worker raced us and is actively listening, bind fails with
    // EADDRINUSE and we exit cleanly without disturbing it.
    let server;
    let closing = false;
    let idleTimer;
    let inFlight = 0;
    let tail = Promise.resolve();

    const unlinkOwnSocket = () => {
        try {
            rmSync(sockPath, { force: true });
        } catch {
            // already removed
        }
    };

    const shutdown = (exitCode = 0) => {
        if (closing) {
            return;
        }
        closing = true;
        if (idleTimer !== undefined) {
            clearTimeout(idleTimer);
            idleTimer = undefined;
        }
        unlinkOwnSocket();
        if (server !== undefined) {
            try {
                server.close(() => process.exit(exitCode));
                // Do not hang on lingering client sockets.
                const force = setTimeout(() => process.exit(exitCode), 500);
                force.unref();
                return;
            } catch {
                // fall through to exit
            }
        }
        process.exit(exitCode);
    };

    const resetIdle = () => {
        if (idleTimer !== undefined) {
            clearTimeout(idleTimer);
        }
        if (closing) {
            return;
        }
        idleTimer = setTimeout(() => {
            if (inFlight === 0) {
                shutdown(0);
            } else {
                resetIdle();
            }
        }, idleMs);
        idleTimer.unref();
    };

    const enqueue = (task) => {
        const next = tail.then(task, task);
        tail = next.then(
            () => undefined,
            () => undefined,
        );
        return next;
    };

    const respond = (socket, payload) => {
        if (!socket.destroyed) {
            socket.end(`${JSON.stringify(payload)}\n`);
        }
    };

    const handleLine = async (socket, line) => {
        inFlight += 1;
        resetIdle();
        let shouldExitStale = false;
        try {
            const req = parseRequest(line);
            if (req === undefined) {
                respond(socket, { code: 0, stderr: `` });
                return;
            }
            const liveFingerprint = fingerprintOf(checkout);
            if (req.fingerprint !== expectedFingerprint || liveFingerprint !== expectedFingerprint) {
                shouldExitStale = true;
                respond(socket, { stale: true });
                return;
            }
            const answer = await enqueue(async () => {
                // Re-check inside the serialized slot in case an earlier queued request detected staleness.
                if (closing || fingerprintOf(checkout) !== expectedFingerprint) {
                    shouldExitStale = true;
                    return { stale: true };
                }
                const result = await runLintEdit(req.file, {
                    checkout,
                    fingerprint: expectedFingerprint,
                    headCache,
                });
                return { code: result.code, stderr: result.stderr };
            });
            respond(socket, answer);
        } catch {
            respond(socket, { stale: true });
        } finally {
            inFlight -= 1;
            resetIdle();
            if (shouldExitStale) {
                // Let the response flush before closing the server and exiting.
                setTimeout(() => shutdown(0), 25).unref();
            }
        }
    };

    server = createServer((socket) => {
        resetIdle();
        let buffer = ``;
        let handled = false;
        socket.setEncoding(`utf8`);
        socket.on(`data`, (chunk) => {
            if (handled) {
                return;
            }
            buffer += chunk;
            if (Buffer.byteLength(buffer, `utf8`) > MAX_LINE_BYTES) {
                handled = true;
                socket.destroy();
                return;
            }
            const nl = buffer.indexOf(`\n`);
            if (nl !== -1) {
                handled = true;
                const line = buffer.slice(0, nl);
                void handleLine(socket, line);
            }
        });
        socket.on(`error`, () => {
            // client disconnected early; nothing to report
        });
    });

    const listenOn = () =>
        new Promise((resolveListen, rejectListen) => {
            server.once(`error`, rejectListen);
            server.listen(sockPath, () => {
                server.off(`error`, rejectListen);
                resolveListen();
            });
        });

    // Try binding directly; if a stale socket file exists, verify it is dead before unlinking and retrying once.
    try {
        await listenOn();
    } catch (error) {
        if (error?.code !== `EADDRINUSE`) {
            process.exit(1);
        }
        // Check whether an active worker already holds the socket; if so, exit quietly.
        const alive = await new Promise((resolveProbe) => {
            import(`node:net`)
                .then(({ connect }) => {
                    const probe = connect(sockPath);
                    const finish = (ok) => {
                        probe.destroy();
                        resolveProbe(ok);
                    };
                    probe.once(`connect`, () => finish(true));
                    probe.once(`error`, () => finish(false));
                    probe.setTimeout(100, () => finish(false));
                })
                .catch(() => resolveProbe(false));
        });
        if (alive) {
            process.exit(0);
        }
        unlinkOwnSocket();
        try {
            await listenOn();
        } catch {
            // Another worker beat us to the bind; let it serve.
            process.exit(0);
        }
    }

    try {
        chmodSync(sockPath, 0o600);
    } catch {
        // best-effort; directory is already 0700
    }

    process.on(`SIGTERM`, () => shutdown(0));
    process.on(`SIGINT`, () => shutdown(0));
    process.on(`SIGHUP`, () => shutdown(0));

    // Keep the event loop alive while the server is listening (idle timer is unref'd only after it fires, so server ref keeps it up).
    resetIdle();

    // Warm oxlint + anti-slop JS plugins in the background inside the serialized queue so the first real request after
    // boot finds the native binding, JS modules, and plugins already loaded.
    void enqueue(async () => {
        if (closing) {
            return;
        }
        try {
            // Trigger oxlint module + plugin loading without touching any tracked file.
            const configPath = join(checkout, existsSync(join(checkout, PLUGINS_CONFIG)) ? PLUGINS_CONFIG : ROOT_CONFIG);
            if (existsSync(configPath)) {
                readFileSync(configPath, `utf8`);
            }
            const { oxlintIn, report } = await import(`./added.mjs`);
            const oxlint = oxlintIn(checkout);
            if (oxlint !== undefined) {
                const config = existsSync(join(checkout, PLUGINS_CONFIG)) ? PLUGINS_CONFIG : ROOT_CONFIG;
                const warmDir = mkdtempSync(join(sockDir, `warm-`));
                try {
                    const warmFile = join(warmDir, `warm.ts`);
                    const { writeFileSync } = await import(`node:fs`);
                    writeFileSync(warmFile, `export {};\n`);
                    await report(oxlint, checkout, config, warmFile);
                } finally {
                    rmSync(warmDir, { recursive: true, force: true });
                }
            }
        } catch {
            // warm-up is best-effort; real requests still work
        }
    });
};

// Only start the server when executed as the entrypoint (tests and lint-edit.mjs import helpers from here).
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
    cacheCompiles();
    const [checkoutArg] = process.argv.slice(2);
    if (checkoutArg === undefined || checkoutArg === ``) {
        process.exit(1);
    }
    try {
        await serve(checkoutArg);
    } catch {
        process.exit(1);
    }
}
