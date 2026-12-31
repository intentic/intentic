import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, request as ask, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { Delayer, within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { extensionApiVersion } from "@intentic/extension-api/protocol";
import { opt } from "../../../opt.js";
import { tokenEquals } from "../../../auth/token-equals.js";
import {
    activationKeyOf,
    BACKEND_CONFIG_ENV,
    BACKEND_HOST_HEADER,
    type BackendDeviceConfig,
    type BackendExtensionStatus,
    type BackendHealth,
    type BackendReload,
    type HostedProcess,
    type HostedProcessStatus,
    type HostPush,
} from "../backend-host-config.js";
import { createProgramLogs } from "./program-logs.js";
import { createThreadHost, type LiveRoom, type UnitStatus, type WantedUnit } from "./thread-host.js";
import { refuse, routeTo } from "./thread-router.js";

/* THE EXTENSION HOST'S PROCESS, spawned and watched by the daemon (threads-supervisor.ts). This is its main thread, and
 * it runs none of the extensions' code: it starts their threads (thread-host.ts), passes each request to the thread its
 * extension runs on (thread-router.ts), and tells the daemon what changed. So it answers whatever an extension does. */

// Changes within this long are one word to the daemon.
const PUSH_AFTER_MS = 50;
// A backend's own health check has its deadline inside the thread; one whose thread says nothing is left at its last.
const DEEP_MS = 5_000;

const stopWith = (message: string): never => {
    console.error(message);
    process.exit(1);
};

const raw = process.env[BACKEND_CONFIG_ENV] ?? stopWith(`missing ${BACKEND_CONFIG_ENV}: this process is only ever started by the sandbox daemon`);
// Out of the environment before anything an extension starts can inherit it: it holds every extension's token.
delete process.env[BACKEND_CONFIG_ENV];
// SAFETY: the daemon of this build wrote it, which the version just below asserts.
const config = JSON.parse(raw) as BackendDeviceConfig;
if (config.apiVersion !== extensionApiVersion) {
    stopWith(`config apiVersion ${config.apiVersion} does not match this build (${extensionApiVersion})`);
}

// The threads' sockets, in a directory only this user may enter.
const dir = mkdtempSync(join(tmpdir(), "intentic-extensions-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

// A process of an extension shares its unit's name with nothing: an extension's id never holds a colon.
const PROCESS = "process:";
const processUnit = (key: string): string => `${PROCESS}${key}`;

// Kept for one that is leaving too: what it prints as it stops is still its log's.
const logOf = new Map<string, string>();
const logs = createProgramLogs((path, error) => console.error(`cannot write ${path}: ${error.message}`));

const push = new Delayer<void>(PUSH_AFTER_MS);
const tellSoon = (): void => {
    // the wait is only ever cancelled by the next one
    push.trigger(tell).catch(() => undefined);
};
const host = createThreadHost({
    host: { daemonUrl: config.daemonUrl, workspaceRoot: config.workspaceRoot, hostToken: config.hostToken },
    dir,
    changed: tellSoon,
    log: (line) => console.log(line),
    out: (id, text) => {
        const path = logOf.get(id);
        if (path !== undefined) {
            logs.write(path, text);
        }
    },
    unable: (detail) => stopWith(`no extension thread can start here: ${detail}`),
});

const extensionStatus = ({ id, state, detail, runsIn, movedOut, off, strays }: UnitStatus): BackendExtensionStatus => ({
    id,
    state,
    ...opt("detail", detail),
    runsIn,
    ...opt("movedOut", movedOut),
    ...opt("off", off),
    ...opt("strays", strays),
});

const processStatus = ({ id, state, detail, runsIn, movedOut, off, restarts, since }: UnitStatus): HostedProcessStatus => ({
    key: id.slice(PROCESS.length),
    state,
    ...opt("detail", detail),
    runsIn,
    ...opt("movedOut", movedOut),
    ...opt("off", off),
    restarts,
    since,
});

const health = (): BackendHealth => {
    const statuses = host.statuses();
    return {
        ok: true,
        extensions: statuses.filter(({ kind }) => kind === "backend").map(extensionStatus),
        processes: statuses.filter(({ kind }) => kind === "process").map(processStatus),
    };
};

const tell = (): void => {
    process.send?.({ health: health(), able: host.able() } satisfies HostPush);
};

const programKeyOf = ({ program, run }: HostedProcess): string => JSON.stringify([program, run]);

const wantedOf = ({ extensions, threads }: BackendReload): WantedUnit[] => {
    const outside = new Set(threads?.outside);
    const placed = threads?.placed ?? {};
    const processes = threads?.processes ?? [];
    for (const { key, log } of processes) {
        logOf.set(processUnit(key), log);
    }
    return [
        ...extensions.map((backend): WantedUnit => ({ unit: { id: backend.id, kind: "backend", backend }, key: activationKeyOf(backend), outside: outside.has(backend.id), placed: placed[backend.id] })),
        ...processes.map(
            (each): WantedUnit => ({ unit: { id: processUnit(each.key), kind: "process", program: each.program }, key: programKeyOf(each), outside: each.outside, placed: placed[each.key] }),
        ),
    ];
};

// One thread's backends as they say they are, or nothing when it does not answer: its last known state stands then.
const deepOf = (live: LiveRoom): Promise<readonly BackendExtensionStatus[]> =>
    within(
        new Promise<readonly BackendExtensionStatus[]>((resolve) => {
            const request = ask({ socketPath: live.room.socket, path: "/health", headers: { [BACKEND_HOST_HEADER]: config.hostToken } }, (response) => {
                // SAFETY: the thread is this build's own (backend-thread.ts), which answers with a BackendHealth.
                json(response).then(
                    (body) => resolve((body as BackendHealth).extensions),
                    () => resolve([]),
                );
            });
            request.on("error", () => resolve([]));
            request.end();
        }),
        DEEP_MS,
        [],
    );

const deepHealth = async (): Promise<BackendHealth> => {
    const said = new Map((await Promise.all(host.rooms().filter((live) => live.ready).map(deepOf))).flat().map((status) => [status.id, status.health]));
    const now = health();
    return { ...now, extensions: now.extensions.map((status) => ({ ...status, ...opt("health", status.state === "running" ? said.get(status.id) : undefined) })) };
};

const answer = (response: ServerResponse, status: number, body: object): void => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
};

// One reload at a time, in the order they came.
let reloads: Promise<unknown> = Promise.resolve();

const reload = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // SAFETY: from the daemon of this build; its one required field is checked just below.
    const body = (await json(request).catch(() => undefined)) as BackendReload | undefined;
    if (!Array.isArray(body?.extensions)) {
        answer(response, 400, { error: "a reload carries { extensions }" });
        return;
    }
    const applied = reloads.then(() => host.apply(wantedOf(body)));
    // the queue only orders the next reload behind this one; this one's caller hears how it went
    reloads = applied.catch(() => undefined);
    await applied;
    answer(response, 200, health());
};

const startAgain = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // SAFETY: as for a reload.
    const body = (await json(request).catch(() => undefined)) as { readonly id?: string; readonly process?: string } | undefined;
    const id = body?.process === undefined ? body?.id : processUnit(body.process);
    const started = id !== undefined && host.startAgain(id);
    answer(response, started ? 200 : 404, started ? health() : { error: "nothing by that name is switched off" });
};

const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // Only what the daemon sent: loopback is shared by the whole sandbox, and who may call is checked in the daemon.
    const presented = request.headers[BACKEND_HOST_HEADER];
    if (config.hostToken === "" || !tokenEquals(typeof presented === "string" ? presented : "", config.hostToken)) {
        answer(response, 401, { error: "unauthorized" });
        return;
    }
    const url = new URL(request.url ?? "/", "http://extension.host");
    const route = `${request.method ?? "GET"} ${url.pathname}`;
    if (route === "GET /health") {
        answer(response, 200, url.searchParams.has("deep") ? await deepHealth() : health());
    } else if (route === "POST /reload") {
        await reload(request, response);
    } else if (route === "POST /start-again") {
        await startAgain(request, response);
    } else {
        await routeTo(host, request, response);
    }
};

const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
        console.error(`${request.method ?? ""} ${request.url ?? ""} failed in the extension host: ${errorMessage(error)}`);
        refuse(response, 500, errorMessage(error));
    });
});
// A backend's answer may take as long as it likes, and so may what is sent to it.
server.requestTimeout = 0;

let draining = false;
const drain = (): void => {
    if (draining) {
        return;
    }
    draining = true;
    void host.end().finally(() => {
        logs.end();
        if (host.lingers()) {
            // Exiting waits for every thread, and one of them is inside a call that may never return.
            rmSync(dir, { recursive: true, force: true });
            process.kill(process.pid, "SIGKILL");
        }
        process.exit(0);
    });
};
process.on("SIGTERM", drain);
process.on("SIGINT", drain);
// The daemon is gone without a word. What it left behind holds ports and connections the next one wants.
process.on("disconnect", drain);

server.listen(config.port, "127.0.0.1", () => {
    const address = server.address();
    // Only this process knows the port it got.
    process.send?.(typeof address === "object" && address !== null ? address.port : config.port);
    reloads = host.apply(wantedOf(config));
});
