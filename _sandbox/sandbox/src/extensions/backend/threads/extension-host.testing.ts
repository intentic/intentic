import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extensionApiVersion } from "@intentic/extension-api/protocol";
import { NO_DECLARED_REACH } from "@intentic/extension-manifest/permissions";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import {
    BACKEND_CONFIG_ENV,
    BACKEND_HOST_HEADER,
    type BackendDeviceConfig,
    type BackendExtensionStatus,
    type BackendHealth,
    type BackendHostExtension,
    type HostPush,
    type ThreadsWanted,
} from "../backend-host-config.js";

// The rebuilt extension host as the sandbox runs it: a real Node process with real threads, since what is tested is what
// V8 and the kernel do to one. Node loads no TypeScript of ours, so its two programs are bundled first, once per run.

let bundled: Promise<string> | undefined;

/** The host's entry, bundled for Node into a directory of this run's. */
export const hostEntry = (): Promise<string> => {
    bundled ??= (async () => {
        const outdir = mkdtempSync(join(tmpdir(), "extension-host-"));
        const built = await Bun.build({
            entrypoints: ["./backend-threads-main.ts", "./backend-thread.ts"].map((file) => fileURLToPath(new URL(file, import.meta.url))),
            outdir,
            target: "node",
            format: "esm",
            splitting: true,
            conditions: ["@intentic/src"],
        });
        if (!built.success) {
            throw new Error(`the extension host could not be bundled: ${built.logs.join("\n")}`);
        }
        return join(outdir, "backend-threads-main.js");
    })();
    return bundled;
};

const dirs = mkdtempSync(join(tmpdir(), "hosted-extensions-"));
let written = 0;

/** An extension whose whole server is `code`, as the daemon would hand it to the host. */
export const extensionOf = async (id: string, code: string, bundle = "1"): Promise<BackendHostExtension> => {
    written += 1;
    const dir = join(dirs, `${String(written)}-${id}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "server.mjs"), code);
    return {
        id,
        dir,
        server: "server.mjs",
        bundle,
        stateDir: join(dir, "state"),
        cacheDir: join(dir, "cache"),
        daemonToken: "token",
        daemonPermissions: [],
        declared: NO_DECLARED_REACH,
        watchKinds: [],
    };
};

/** A backend answering `GET /<path>` with what `routes` holds for it, each an expression that may use `api`. */
export const serving = (routes: Readonly<Record<string, string>>, before = ""): string => `
import { execFileSync } from "node:child_process";
export const activateServer = async (api) => {
    ${before}
    const routes = { ping: async () => "pong", ${Object.entries(routes).map(([path, code]) => `${JSON.stringify(path)}: async () => { ${code} }`).join(", ")} };
    api.routes.mount(async (request) => {
        const route = routes[new URL(request.url).pathname.slice(1)];
        return route === undefined ? undefined : new Response(String(await route()));
    });
    return { deactivate: () => {} };
};
`;

export interface RunningHost {
    readonly child: ChildProcess;
    // Everything it printed.
    readonly said: () => string;
    // What it last said of its extensions, without asking.
    readonly pushed: () => BackendHealth | undefined;
    readonly statusOf: (id: string) => BackendExtensionStatus | undefined;
    // The body of an extension's answer, or its status and what it said when it refused.
    readonly get: (id: string, path: string, method?: string) => Promise<string>;
    readonly post: (path: string, body: object) => Promise<Response>;
    readonly health: (deep?: boolean) => Promise<BackendHealth>;
    readonly stop: () => Promise<number | null>;
}

export const startHost = async (extensions: readonly BackendHostExtension[], threads?: Partial<ThreadsWanted>, daemonUrl = "http://127.0.0.1:9"): Promise<RunningHost> => {
    const config: BackendDeviceConfig = {
        port: 0,
        hostToken: "host-token",
        daemonUrl,
        workspaceRoot: dirs,
        apiVersion: extensionApiVersion,
        extensions,
        threads: { outside: [], placed: {}, processes: [], ...threads },
    };
    const env: NodeJS.ProcessEnv = { ...process.env, [BACKEND_CONFIG_ENV]: JSON.stringify(config) };
    delete env["NODE_OPTIONS"];
    const child = spawn("node", [await hostEntry()], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let said = "";
    let port = 0;
    let pushed: BackendHealth | undefined;
    for (const stream of [child.stdout, child.stderr]) {
        stream?.on("data", (chunk: Buffer) => {
            said += chunk.toString("utf8");
        });
    }
    child.on("message", (message) => {
        if (typeof message === "number") {
            port = message;
        } else {
            // SAFETY: the host under test sends nothing else.
            pushed = (message as HostPush).health;
        }
    });
    const headers = { [BACKEND_HOST_HEADER]: config.hostToken, "content-type": "application/json" };
    await waitFor(() => {
        if (port === 0) {
            throw new Error(`the extension host is not listening:\n${said}`);
        }
    }, SETTLES);
    const at = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;
    return {
        child,
        said: () => said,
        pushed: () => pushed,
        statusOf: (id) => pushed?.extensions.find((status) => status.id === id),
        get: async (id, path, method = "GET") => {
            const answer = await fetch(at(`/x/${id}/${path}`), { method, headers });
            const body = await answer.text();
            return answer.ok ? body : `${String(answer.status)} ${body}`;
        },
        post: (path, body) => fetch(at(path), { method: "POST", headers, body: JSON.stringify(body) }),
        health: async (deep = false) => (await (await fetch(at(deep ? "/health?deep=1" : "/health"), { headers })).json()) as BackendHealth,
        stop: async () => {
            if (child.exitCode !== null || child.signalCode !== null) {
                return child.exitCode;
            }
            const gone = new Promise<number | null>((resolve) => child.once("exit", resolve));
            child.kill("SIGTERM");
            return gone;
        },
    };
};

export interface Outage {
    // The longest any one answer of the bystander's took, and how many it gave; a refusal is an answer of its own.
    readonly longestMs: number;
    readonly answers: number;
    readonly refused: readonly string[];
}

/** Asks a bystander for as long as `during` runs, and says how long it was ever kept waiting. */
export const outageOf = async (host: RunningHost, id: string, during: () => Promise<void>): Promise<Outage> => {
    const over = new AbortController();
    let longestMs = 0;
    let answers = 0;
    const refused: string[] = [];
    const asking = (async () => {
        while (!over.signal.aborted) {
            const at = performance.now();
            const answer = await host.get(id, "ping");
            longestMs = Math.max(longestMs, performance.now() - at);
            answers += 1;
            if (answer !== "pong") {
                refused.push(answer);
            }
            await Bun.sleep(5);
        }
    })();
    try {
        await during();
    } finally {
        over.abort();
        await asking;
    }
    return { longestMs: Math.round(longestMs), answers, refused };
};
