import { AsyncLocalStorage } from "node:async_hooks";
import { readlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { createAdaptorServer } from "@hono/node-server";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionProcessModule, RunningProcess } from "@intentic/extension-api/runtime";
import { healthWithin } from "@intentic/extension-api/runtime";
import { tokenEquals } from "../../../auth/token-equals.js";
import { answerExtension, json } from "../backend-answers.js";
import { BACKEND_HOST_HEADER, type BackendExtensionStatus } from "../backend-host-config.js";
import { type LoadedExtension, loadOne, unload } from "../backend-load.js";
import { extensionOfPath } from "../extension-of-path.js";
import { markBlockingCalls } from "./blocking-calls.js";
import { type HeldMemory, sampleHeldMemory } from "./held-memory.js";
import { dirOf, type FromThread, RUNNING_UNIT, START_ENV, type ThreadStart, type ThreadUnit, TOLD, type ToThread } from "./thread-wire.js";
import { ownerOfStack, pathsOf, type UnitPaths } from "./unit-paths.js";

/* ONE THREAD OF THE EXTENSION HOST, OR ONE PROCESS OF IT. It loads what the main thread names, answers their requests on
 * a Unix socket of its own, and says what goes wrong and whose it is. It decides nothing: moving an extension out,
 * restarting and switching off are the main thread's (thread-host.ts). */

// A hosted process is told to stop and gets this long, what a process of its own had before SIGKILL.
const STOP_DEADLINE_MS = 2_500;

const port = parentPort;
const say = (message: FromThread): void => {
    if (port === null) {
        process.send?.(message);
        return;
    }
    port.postMessage(message, []);
};

const readStart = (): ThreadStart => {
    if (port !== null) {
        // SAFETY: the main thread of this build is the only thing that starts this one (thread-room.ts).
        return workerData as ThreadStart;
    }
    const raw = process.env[START_ENV];
    delete process.env[START_ENV];
    if (raw === undefined) {
        throw new Error(`missing ${START_ENV}: this program is only ever started by the extension host`);
    }
    // SAFETY: as above.
    return JSON.parse(raw) as ThreadStart;
};

const start = readStart();

// Whose code runs, carried across every await, timer and event it starts: what a stack that names nobody is read with.
const running = new AsyncLocalStorage<string>();
Object.defineProperty(globalThis, Symbol.for(RUNNING_UNIT), { value: () => running.getStore() });

interface Held {
    readonly unit: ThreadUnit;
    readonly paths: UnitPaths;
    // The backend's loaded code, or the hosted process's own stop.
    loaded?: LoadedExtension;
    process?: RunningProcess;
    // Closes what the runtime holds open for an activation still under way.
    close?: () => void;
    // Given up on by the main thread: an answer that comes later is let go of, not reported.
    abandoned?: boolean;
}

const held = new Map<string, Held>();
// Every unit this thread was ever given, in order: the main thread keeps the same list, so a number names one.
const numbered: string[] = [];
const paths = (): readonly UnitPaths[] => [...held.values()].map((each) => each.paths);

// What an extension asked of `process.exit` on a thread it shares: its own work ends there, nobody else's does.
class ExitRefused extends Error {
    override readonly name = "ExitRefused";
}

const ownerOfError = (error: unknown): string | undefined => {
    const stack = error instanceof Error ? error.stack : undefined;
    return (stack === undefined ? undefined : ownerOfStack(paths(), stack)) ?? running.getStore();
};

const stray = (error: unknown): void => {
    if (error instanceof ExitRefused) {
        return;
    }
    say({ say: "stray", id: ownerOfError(error), message: errorMessage(error), stack: error instanceof Error ? error.stack : undefined });
};
process.on("unhandledRejection", stray);
process.on("uncaughtException", stray);

const endThread = process.exit.bind(process);
// Its type says it never returns, which the throw keeps: whatever called it stops there.
process.exit = ((code?: number) => {
    const id = ownerOfError(new Error("process.exit"));
    say({ say: "exiting", id, code: Number(code ?? process.exitCode ?? 0) });
    if (!start.shared) {
        return endThread(code);
    }
    throw new ExitRefused("process.exit was called on a thread other extensions share");
}) as typeof process.exit;

if (start.sharesProcess) {
    // A crash in native code ends every thread of the process, and some addons crash as their thread ends (Discord's
    // voice library did, each time). Refused before it is loaded; the main thread gives the extension a process.
    process.dlopen = (_module: object, file: string) => {
        say({ say: "native", id: ownerOfError(new Error(file)), file });
        throw new Error(`${file} is native code, which an extension runs in a process of its own`);
    };
}

const numberOf = (id: string | undefined): number => numbered.indexOf(id ?? "") + 1;
const told = start.told === undefined ? undefined : new Int32Array(start.told);
if (told !== undefined) {
    markBlockingCalls(told, () => numberOf(running.getStore()));
}

// The requests begun and not answered, by whose they are: a thread that ends or stands still is most likely at the one it began.
const begun = new Map<string, number>();
const atWork = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const count = (by: 1 | -1): void => {
        const now = (begun.get(id) ?? 0) + by;
        if (now === 0) {
            begun.delete(id);
        } else {
            begun.set(id, now);
        }
        if (told !== undefined) {
            const [only] = begun.keys();
            Atomics.store(told, TOLD.atWork, begun.size === 1 ? numberOf(only) : 0);
        }
    };
    count(1);
    try {
        return await work();
    } finally {
        count(-1);
    }
};

// What a hosted process prints is its own log's, as it was when the process was one.
for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), done?: (error?: Error | null) => void): boolean => {
        const id = running.getStore();
        if (id === undefined || held.get(id)?.unit.kind !== "process") {
            return typeof encoding === "function" ? write(chunk, encoding) : write(chunk, encoding, done);
        }
        say({ say: "out", id, text: typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8") });
        const written = typeof encoding === "function" ? encoding : done;
        if (written !== undefined) {
            queueMicrotask(() => written());
        }
        return true;
    }) as typeof stream.write;
}

const memory: HeldMemory | undefined = start.shared ? sampleHeldMemory() : undefined;

const inherited = (): Record<string, string> =>
    Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const])));

const startProgram = async (unit: Extract<ThreadUnit, { kind: "process" }>): Promise<RunningProcess> => {
    const { dir, module, bundle, env } = unit.program;
    const imported = (await import(`${pathToFileURL(join(dir, module)).href}?v=${encodeURIComponent(bundle)}`)) as Partial<ExtensionProcessModule>;
    if (typeof imported.startProcess !== "function") {
        throw new Error(`${module} exports no startProcess({ env })`);
    }
    // As a process of its own would find it: what the host itself was started with, and its own on top.
    return (await imported.startProcess({ env: { ...inherited(), ...env } })) ?? {};
};

const letGo = async (entry: Held): Promise<void> => {
    const { loaded, process: program } = entry;
    if (loaded !== undefined) {
        await running.run(entry.unit.id, () => unload(loaded));
    } else {
        entry.close?.();
    }
    const stop = program?.stop;
    if (stop !== undefined) {
        // a stop that throws or is late is a program already told to end
        await running.run(entry.unit.id, () => within(async () => stop(), STOP_DEADLINE_MS, undefined, { unref: true })).catch(() => undefined);
    }
};

const begin = async (unit: ThreadUnit): Promise<void> => {
    const entry: Held = { unit, paths: pathsOf(unit.id, dirOf(unit)) };
    held.set(unit.id, entry);
    let failure: string | undefined;
    try {
        if (unit.kind === "backend") {
            entry.loaded = await loadOne(start.host, unit.backend, (slots) => {
                entry.close = slots.close;
            });
            failure = entry.loaded.status.state === "error" ? (entry.loaded.status.detail ?? "it failed to start") : undefined;
        } else {
            entry.process = await startProgram(unit);
        }
    } catch (error) {
        failure = errorMessage(error);
    }
    if (entry.abandoned === true) {
        await letGo(entry);
        return;
    }
    if (failure !== undefined) {
        say({ say: "failed", id: unit.id, detail: failure });
        return;
    }
    say({ say: "started", id: unit.id, stoppable: unit.kind === "process" || entry.loaded?.status.reloadable === true });
};

const stop = async (ids: readonly string[]): Promise<void> => {
    await Promise.all(
        ids.map(async (id) => {
            const entry = held.get(id);
            if (entry !== undefined) {
                await letGo(entry);
                held.delete(id);
            }
        }),
    );
    say({ say: "stopped", ids });
};

// Every backend's own account of itself, under the health deadline; an `ok` with nothing to say is left off.
const healthReport = (): Promise<BackendExtensionStatus[]> =>
    Promise.all(
        [...held.values()].flatMap((entry) => {
            const { loaded } = entry;
            const activation = loaded?.activation;
            return loaded === undefined || activation === undefined
                ? []
                : [
                      running.run(entry.unit.id, async () => {
                          const health = await healthWithin(activation);
                          return health.state === "ok" && health.detail === undefined ? loaded.status : { ...loaded.status, health };
                      }),
                  ];
        }),
    );

const answer = async (request: Request): Promise<Response> => {
    // The socket is a path every process of the sandbox can reach, so the token is asked here too, not only of the main
    // thread's port.
    if (start.host.hostToken === "" || !tokenEquals(request.headers.get(BACKEND_HOST_HEADER) ?? "", start.host.hostToken)) {
        return json({ error: "unauthorized" }, 401);
    }
    const url = new URL(request.url);
    if (url.pathname === "/health") {
        return json({ ok: true, extensions: await healthReport() }, 200);
    }
    const loadedOr = (id: string) => held.get(id)?.loaded ?? json({ error: `no backend for extension "${id}"` }, 404);
    const id = extensionOfPath(url.pathname);
    return id === undefined ? answerExtension(request, loadedOr) : running.run(id, () => atWork(id, () => answerExtension(request, loadedOr)));
};

const server = createAdaptorServer({ fetch: answer });

const end = async (): Promise<void> => {
    await Promise.all([...held.values()].map(letGo));
    server.close();
    endThread(0);
};

const hear = (message: ToThread): void => {
    switch (message.ask) {
        case "ping":
            say({ say: "pong", n: message.n });
            return;
        case "start":
            for (const unit of message.units) {
                numbered.push(unit.id);
                // At once and each on its own: one that never ends holds none of the others.
                void running.run(unit.id, () => begin(unit));
            }
            return;
        case "stop":
            void stop(message.ids);
            return;
        case "abandon": {
            const entry = held.get(message.id);
            if (entry !== undefined) {
                entry.abandoned = true;
                entry.close?.();
                held.delete(message.id);
            }
            return;
        }
        case "holders":
            void memory?.holders(paths()).then((holders) => say({ say: "holders", holders }));
            return;
        case "end":
            void end();
    }
};

if (port === null) {
    // SAFETY: only the main thread of this build holds the other end of the channel.
    process.on("message", (message) => hear(message as ToThread));
    // The host is gone, and nothing is left to answer for.
    process.on("disconnect", () => endThread(0));
} else {
    port.on("message", hear);
}

// The kernel's number for this thread, which its file system says only to the thread itself.
const taskOf = (): string | undefined => {
    try {
        return readlinkSync("/proc/thread-self").split("/").at(-1);
    } catch {
        // not Linux
        return undefined;
    }
};

server.listen(start.socket, () => say({ say: "ready", task: taskOf() }));
