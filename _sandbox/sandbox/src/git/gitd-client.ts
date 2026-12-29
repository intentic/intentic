import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { nativeBuilt } from "../seams/native-accel.js";

// Resident native Git read engine client (native/gitd.c): keeps packfile mmaps, commit-graph and packed-refs hot
// in one lightweight (~3–15 MB) C daemon over a Unix domain socket so hot read-only ancestry/tree/ref queries cost
// ~0.1 ms with zero subprocess forks.
//
// Everything here is an optional accelerator: if the binary is unbuilt, disabled (`INTENTIC_GITD=0`), unreachable,
// or answers `{ ok: false, fallback: true }` (reftable, SHA-256, shallow/grafts, ambiguous criss-cross merge-base),
// every method returns `undefined` so callers fall back transparently to real `git`.

const DEFAULT_IDLE_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const CONNECT_BACKOFF_MS = 5_000;

const EnvelopeSchema = z.object({
    id: z.string(),
    ok: z.boolean(),
    fallback: z.boolean().optional(),
    pid: z.number().optional(),
    sha: z.string().optional(),
    trees: z.array(z.string()).optional(),
    ancestor: z.boolean().optional(),
    base: z.string().nullable().optional(),
    refs: z.array(z.tuple([z.string(), z.string()])).optional(),
});

type GitdResponse = z.infer<typeof EnvelopeSchema>;

type GitdRequestPayload =
    | { readonly op: "ping" }
    | { readonly op: "rev_parse"; readonly dir: string; readonly rev: string }
    | { readonly op: "trees_of"; readonly dir: string; readonly revs: readonly string[] }
    | { readonly op: "is_ancestor"; readonly dir: string; readonly ancestor: string; readonly descendant: string }
    | { readonly op: "merge_base"; readonly dir: string; readonly a: string; readonly b: string }
    | { readonly op: "list_refs"; readonly dir: string; readonly prefixes: readonly string[] };

interface PendingCall {
    readonly resolve: (value: GitdResponse | undefined) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

const defaultSocketPath = (): string => {
    const uid = process.getuid?.() ?? 0;
    const base = join(tmpdir(), `intentic-gitd-${String(uid)}`);
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const tag = createHash("sha256").update(nativeBuilt("gitd")).digest("hex").slice(0, 10);
    return join(base, `gitd-${tag}.sock`);
};

export interface GitdClient {
    readonly ping: () => Promise<number | undefined>;
    readonly revParse: (dir: string, rev: string) => Promise<string | undefined>;
    readonly treesOf: (dir: string, revs: readonly string[]) => Promise<string[] | undefined>;
    readonly isAncestor: (dir: string, ancestor: string, descendant: string) => Promise<boolean | undefined>;
    readonly mergeBase: (dir: string, a: string, b: string) => Promise<{ readonly base: string | undefined } | undefined>;
    readonly listRefs: (dir: string, prefixes: readonly string[]) => Promise<readonly (readonly [string, string])[] | undefined>;
    readonly close: () => void;
}

export interface GitdClientOptions {
    readonly binaryPath?: string;
    readonly socketPath?: string;
    readonly idleMs?: number;
    readonly autoSpawn?: boolean;
}

export const createGitdClient = (options: GitdClientOptions = {}): GitdClient => {
    const binaryPath = options.binaryPath ?? nativeBuilt("gitd");
    const socketPath = options.socketPath ?? defaultSocketPath();
    const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    const autoSpawn = options.autoSpawn ?? true;

    let socket: Socket | undefined;
    let connecting: Promise<Socket | undefined> | undefined;
    let unavailableUntil = 0;
    let nextId = 1;
    let buffer = "";
    const pending = new Map<string, PendingCall>();

    const failAll = (): void => {
        for (const [id, entry] of pending) {
            clearTimeout(entry.timer);
            pending.delete(id);
            entry.resolve(undefined);
        }
    };

    const detach = (): void => {
        const current = socket;
        socket = undefined;
        buffer = "";
        if (current !== undefined) {
            current.removeAllListeners();
            current.destroy();
        }
        failAll();
    };

    const onData = (chunk: string): void => {
        buffer += chunk;
        for (;;) {
            const newline = buffer.indexOf("\n");
            if (newline === -1) {
                break;
            }
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line === "") {
                continue;
            }
            const parsed = parseJsonWith(line, EnvelopeSchema);
            if (parsed === undefined) {
                continue;
            }
            const entry = pending.get(parsed.id);
            if (entry === undefined) {
                continue;
            }
            clearTimeout(entry.timer);
            pending.delete(parsed.id);
            if (pending.size === 0) {
                socket?.unref();
            }
            entry.resolve(parsed);
        }
    };

    const dialOnce = (): Promise<Socket | undefined> =>
        new Promise((resolve) => {
            const conn = createConnection(socketPath);
            let settled = false;
            const finish = (result: Socket | undefined): void => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                if (result === undefined) {
                    conn.removeAllListeners();
                    conn.destroy();
                }
                resolve(result);
            };
            const timer = setTimeout(() => finish(undefined), 1_000);
            timer.unref();
            conn.once("connect", () => {
                conn.setEncoding("utf8");
                conn.on("data", onData);
                conn.on("error", detach);
                conn.on("close", detach);
                conn.unref();
                finish(conn);
            });
            conn.once("error", () => finish(undefined));
        });

    const spawnDaemon = (): boolean => {
        if (!autoSpawn || !existsSync(binaryPath)) {
            return false;
        }
        try {
            const child = spawn(binaryPath, ["--socket", socketPath, "--idle-ms", String(idleMs)], {
                detached: true,
                stdio: "ignore",
            });
            child.unref();
            return true;
        } catch {
            return false;
        }
    };

    const ensureConnected = async (): Promise<Socket | undefined> => {
        if (process.platform !== "linux" || process.env["INTENTIC_GITD"] === "0") {
            return undefined;
        }
        if (socket !== undefined && !socket.destroyed) {
            return socket;
        }
        if (Date.now() < unavailableUntil) {
            return undefined;
        }
        if (connecting !== undefined) {
            return connecting;
        }
        connecting = (async (): Promise<Socket | undefined> => {
            const existing = await dialOnce();
            if (existing !== undefined) {
                socket = existing;
                return existing;
            }
            if (!spawnDaemon()) {
                unavailableUntil = Date.now() + CONNECT_BACKOFF_MS;
                return undefined;
            }
            // Wait briefly for the spawned C binary to bind its socket (typically <3 ms).
            for (let attempt = 0; attempt < 25; attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 10));
                const dialed = await dialOnce();
                if (dialed !== undefined) {
                    socket = dialed;
                    return dialed;
                }
            }
            unavailableUntil = Date.now() + CONNECT_BACKOFF_MS;
            return undefined;
        })().finally(() => {
            connecting = undefined;
        });
        return connecting;
    };

    const request = async (payload: GitdRequestPayload): Promise<GitdResponse | undefined> => {
        const conn = await ensureConnected();
        if (conn === undefined || conn.destroyed) {
            return undefined;
        }
        const id = String(nextId++);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (pending.delete(id)) {
                    resolve(undefined);
                }
                if (pending.size === 0) {
                    conn.unref();
                }
            }, REQUEST_TIMEOUT_MS);
            timer.unref();
            pending.set(id, { resolve, timer });
            conn.ref();
            const line = `${JSON.stringify({ id, ...payload })}\n`;
            conn.write(line, (err) => {
                if (err !== null && err !== undefined) {
                    const entry = pending.get(id);
                    if (entry !== undefined) {
                        clearTimeout(entry.timer);
                        pending.delete(id);
                        entry.resolve(undefined);
                    }
                    detach();
                }
            });
        });
    };

    return {
        ping: async () => {
            const res = await request({ op: "ping" });
            return res?.ok === true ? res.pid : undefined;
        },
        revParse: async (dir, rev) => {
            const res = await request({ op: "rev_parse", dir, rev });
            return res?.ok === true ? res.sha : undefined;
        },
        treesOf: async (dir, revs) => {
            if (revs.length === 0) {
                return [];
            }
            const res = await request({ op: "trees_of", dir, revs });
            if (res?.ok !== true || res.trees === undefined || res.trees.length !== revs.length) {
                return undefined;
            }
            return res.trees;
        },
        isAncestor: async (dir, ancestor, descendant) => {
            const res = await request({ op: "is_ancestor", dir, ancestor, descendant });
            return res?.ok === true ? res.ancestor : undefined;
        },
        mergeBase: async (dir, a, b) => {
            const res = await request({ op: "merge_base", dir, a, b });
            if (res?.ok !== true || res.base === undefined) {
                return undefined;
            }
            return { base: res.base ?? undefined };
        },
        listRefs: async (dir, prefixes) => {
            const res = await request({ op: "list_refs", dir, prefixes });
            return res?.ok === true ? res.refs : undefined;
        },
        close: detach,
    };
};

let shared: GitdClient | undefined;

/** Shared lazy client for the daemon's resident `gitd` accelerator, or undefined on non-Linux / disabled / unbuilt. */
export const gitdClient = (): GitdClient | undefined => {
    if (process.platform !== "linux" || process.env["INTENTIC_GITD"] === "0") {
        return undefined;
    }
    if (shared === undefined) {
        if (!existsSync(nativeBuilt("gitd"))) {
            return undefined;
        }
        shared = createGitdClient();
    }
    return shared;
};

/** Closes and clears the shared client (used in tests and clean shutdown). */
export const closeGitdClient = (): void => {
    shared?.close();
    shared = undefined;
};
