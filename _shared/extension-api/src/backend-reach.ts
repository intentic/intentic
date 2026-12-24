import { createBackoff, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import type { ExtensionDeclaredReach } from "@intentic/extension-manifest/permissions";
import {
    EXTENSION_EVENT_KINDS,
    EXTENSION_EVENTS_HEARTBEAT_MS,
    EXTENSION_EVENTS_KINDS_PARAM,
    type ExtensionActivity,
    extensionActivityUrl,
    ExtensionEventSchema,
    extensionEventsUrl,
    ExtensionExecResultSchema,
    extensionExecUrl,
    type ExtensionIdentitySign,
    ExtensionIdentitySignedSchema,
    extensionIdentitySignUrl,
    extensionIdentityUrl,
    type ExtensionWorkHold,
    extensionWorkHoldUrl,
} from "@intentic/sandbox-contract/extension-protocol";
import { SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import type { z } from "zod";
import type { Disposable } from "./disposable.js";
import type { ExtensionServerApi } from "./server.js";
import type { ConnectedDevices, ExecOptions, ExecResult, RunSettled, SandboxActivity } from "./server-reach.js";

// What an extension's Node code hears and asks of the daemon besides its typed calls: the event stream (its settings, the
// workspace's changes and the kinds its manifest declares), work it holds in flight or promises for later, commands it runs under a workload
// class, (2026-11-26) rows it writes in the sandbox's activity feed, and (2026-11-28) the sandbox's identity: its document
// and records signed as it. One implementation for the backend host and every declared process (runtime.ts); each declared reach
// is refused here before anything is sent, naming the manifest field, and the daemon refuses it again when asked.

type DaemonRequest = ExtensionServerApi["daemon"]["request"];

// What a listener of each kind is handed: the names that moved for the workspace's and settings' kinds, the frame itself
// for the kinds an extension declares.
interface Heard {
    readonly files: readonly string[];
    readonly refs: readonly string[];
    readonly repos: readonly string[];
    readonly settings: readonly string[];
    readonly run: RunSettled;
    readonly activity: SandboxActivity;
    // (2026-11-26) A batch of CI feed frames, one per frame as it is heard; empty after a gap, as the workspace's kinds are.
    readonly ci: readonly CiFeedEvent[];
    // (2026-12-09) The computers connected now, the whole set each frame.
    readonly devices: ConnectedDevices;
}
type HeardKind = keyof Heard;
type Listener<K extends HeardKind> = (heard: Heard[K]) => void;
type Listeners = { readonly [K in HeardKind]: Set<Listener<K>> };
type Deliver = <K extends HeardKind>(kind: K, heard: Heard[K]) => void;

// How long a connection may go without a frame before it is taken for dead: three missed heartbeats.
const SILENCE_MS = EXTENSION_EVENTS_HEARTBEAT_MS * 3;

// Every complete line in `buffer`, and what is left after the last one.
const splitLines = (buffer: string) => {
    const parts = buffer.split("\n");
    const rest = parts.pop() ?? "";
    return { lines: parts.map((line) => line.trim()).filter((line) => line !== ""), rest };
};

// Hands a frame to its kind's listeners; a line this version cannot read (not JSON, or a kind a newer daemon sends) is
// skipped rather than fatal.
const deliverLine = (line: string, deliver: Deliver): void => {
    const event = parseJsonWith(line, ExtensionEventSchema);
    switch (event?.kind) {
        case undefined:
        case "heartbeat":
            return;
        case "files":
            deliver("files", event.paths);
            return;
        case "settings":
            deliver("settings", event.keys);
            return;
        case "refs":
        case "repos":
            deliver(event.kind, event.repos);
            return;
        case "run": {
            const { kind: _kind, ...run } = event;
            deliver("run", run);
            return;
        }
        case "activity":
            deliver("activity", { live: event.live });
            return;
        case "ci":
            deliver("ci", [event.event]);
            return;
        case "devices":
            deliver("devices", { connected: event.connected });
            return;
    }
};

// Reads one ndjson answer to its end, handing each complete line on; ends when the daemon ends it, `outer` aborts, or it
// falls silent past three heartbeats.
const readStream = async (open: (signal: AbortSignal) => Promise<Response>, outer: AbortSignal, line: (text: string) => void): Promise<void> => {
    const connection = new AbortController();
    const abort = (): void => connection.abort();
    outer.addEventListener("abort", abort, { once: true });
    let silence = setTimeout(abort, SILENCE_MS);
    try {
        const response = await open(connection.signal);
        if (!response.ok || response.body === null) {
            throw new Error(`the daemon answered ${response.status}${response.ok ? "" : `: ${(await response.text()).slice(0, 300)}`}`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            clearTimeout(silence);
            silence = setTimeout(abort, SILENCE_MS);
            const split = splitLines(buffer + decoder.decode(chunk.value, { stream: true }));
            buffer = split.rest;
            for (const each of split.lines) {
                line(each);
            }
        }
    } finally {
        clearTimeout(silence);
        outer.removeEventListener("abort", abort);
    }
};

export interface Streaming {
    readonly open: (signal: AbortSignal) => Promise<Response>;
    readonly line: (text: string) => void;
    // Before every connection after the first, since frames may have been missed in between.
    readonly gap: () => void;
    readonly dropped: (why: string) => void;
}

// Keeps one stream open while `signal` stands, connected again with backoff whenever it ends.
export const keepStreaming = async ({ open, line, gap, dropped }: Streaming, signal: AbortSignal): Promise<void> => {
    let connections = 0;
    const backoff = createBackoff({ floorMs: 1_000, capMs: 30_000, stableMs: SILENCE_MS });
    // allow(product-polling): reconnect backoff after the stream ended or failed; an open stream is waited on, not polled.
    while (!signal.aborted) {
        if (connections > 0) {
            gap();
        }
        connections += 1;
        const opened = Date.now();
        try {
            await readStream(open, signal, line);
        } catch (error) {
            if (!signal.aborted) {
                dropped(errorMessage(error));
            }
        }
        if (signal.aborted) {
            return;
        }
        await sleep(backoff.next(Date.now() - opened), { signal, unref: true });
    }
};

// The extension's event stream: opened by the first listener, closed with the last, reconnected with backoff while
// anything listens. A drop means frames were missed, so a reconnect tells every listener of a workspace, settings or CI
// kind "anything may have changed" with an empty list, which is what a reader of an empty batch already does; `activity`
// and `devices` are told afresh by the new stream itself, and a `run` missed in the gap is the reader's to catch up on.
const createEventHub = (open: (signal: AbortSignal) => Promise<Response>, log: (message: string) => void) => {
    const listeners: Listeners = { files: new Set(), refs: new Set(), repos: new Set(), settings: new Set(), run: new Set(), activity: new Set(), ci: new Set(), devices: new Set() };
    let running: AbortController | undefined;
    const count = (): number => Object.values(listeners).reduce((sum, set) => sum + set.size, 0);
    // SAFETY: `listeners[kind]` holds listeners of this very kind; the mapped type cannot say so through an index.
    const setOf = <K extends HeardKind>(kind: K): Set<Listener<K>> => listeners[kind] as Set<Listener<K>>;

    const deliver: Deliver = (kind, heard) => {
        for (const listener of setOf(kind)) {
            try {
                listener(heard);
            } catch (error) {
                // A throwing listener is its own bug; the stream and every other listener carry on.
                log(`a ${kind} listener threw: ${errorMessage(error)}`);
            }
        }
    };

    const streaming: Streaming = {
        open,
        line: (text) => deliverLine(text, deliver),
        gap: () => {
            for (const kind of EXTENSION_EVENT_KINDS) {
                deliver(kind, []);
            }
            deliver("ci", []);
        },
        dropped: (why) => log(`the event stream dropped (${why}); reconnecting`),
    };

    const subscribe = <K extends HeardKind>(kind: K, listener: Listener<K>): Disposable => {
        setOf(kind).add(listener);
        if (running === undefined) {
            running = new AbortController();
            void keepStreaming(streaming, running.signal);
        }
        return {
            dispose: () => {
                setOf(kind).delete(listener);
                if (count() === 0) {
                    running?.abort();
                    running = undefined;
                }
            },
        };
    };

    return {
        subscribe,
        close: (): void => {
            for (const set of Object.values(listeners)) {
                set.clear();
            }
            running?.abort();
            running = undefined;
        },
    };
};

// One hold (`api.work.hold`, and with `at` the promise under `api.work.at`): the hold door's answer kept open, and opened
// again after a drop, until disposed. Holding is best effort by design: a daemon that refuses it is said once in the log,
// never thrown at the holder mid-work.
const holdWork = (request: DaemonRequest, hold: ExtensionWorkHold, log: (message: string) => void): Disposable => {
    const held = new AbortController();
    let told = false;
    void keepStreaming(
        {
            open: (signal) => request(extensionWorkHoldUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(hold), signal }),
            line: () => undefined,
            gap: () => undefined,
            dropped: (why) => {
                if (!told) {
                    told = true;
                    log(`holding "${hold.label}" failed (${why}); trying again until it is let go`);
                }
            },
        },
        held.signal,
    );
    return { dispose: () => held.abort() };
};

// The longest wait setTimeout takes; past it the delay overflows and the timer fires at once.
const TIMER_MAX_MS = 2 ** 31 - 1;

// Work promised for a moment (`api.work.at`): the hold door kept open with the moment on it, so the daemon counts the
// promise, beside the clock that keeps it. The promise stands until the run settles, so a machine started again for it is
// not put back to sleep underneath it.
const promiseWork = (request: DaemonRequest, promise: { readonly label: string; readonly at: number }, run: () => void | Promise<void>, log: (message: string) => void): Disposable => {
    const promised = holdWork(request, promise, log);
    let clock: ReturnType<typeof setTimeout>;
    const due = async (): Promise<void> => {
        try {
            await run();
        } catch (error) {
            log(`"${promise.label}" failed: ${errorMessage(error)}`);
        } finally {
            promised.dispose();
        }
    };
    const wait = (): void => {
        const left = promise.at - Date.now();
        clock = left > TIMER_MAX_MS ? setTimeout(wait, TIMER_MAX_MS) : setTimeout(() => void due(), Math.max(0, left));
        // A promise must not keep a stopping backend alive.
        clock.unref?.();
    };
    wait();
    return {
        dispose: () => {
            clearTimeout(clock);
            promised.dispose();
        },
    };
};

const EXEC_TIMEOUT_MS = 10 * 60_000;
const EXEC_OUTPUT_BYTES = 1024 * 1024;

// One command through the exec door, its answer read by the contract's schema. JSON leaves an absent option out.
const execThrough = async (request: DaemonRequest, argv: readonly string[], options: ExecOptions): Promise<ExecResult> => {
    const body = JSON.stringify({
        argv,
        class: options.class ?? "command",
        timeoutMs: options.timeoutMs ?? EXEC_TIMEOUT_MS,
        outputBytes: options.outputBytes ?? EXEC_OUTPUT_BYTES,
        cwd: options.cwd,
        env: options.env,
        stdin: options.stdin,
        keep: options.keep,
        label: options.label,
    });
    const answered = await request(extensionExecUrl(), { method: "POST", headers: { "content-type": "application/json" }, body, signal: options.signal ?? null });
    if (!answered.ok) {
        throw new Error(`daemon answered ${answered.status} for POST ${extensionExecUrl()}: ${(await answered.text()).slice(0, 300)}`);
    }
    return ExtensionExecResultSchema.parse(await answered.json());
};

// A door's JSON answer read by its schema, or the daemon's refusal as an error naming the route.
const answerWith = async <S extends z.ZodType>(schema: S, answered: Response, method: string, url: string): Promise<z.output<S>> => {
    if (!answered.ok) {
        throw new Error(`daemon answered ${answered.status} for ${method} ${url}: ${(await answered.text()).slice(0, 300)}`);
    }
    return schema.parse(await answered.json());
};

// A refusal before anything is sent, naming the manifest field that would allow it.
const undeclared = (id: string, what: string, field: string): Error => new Error(`extension "${id}" ${what}: declare it in ${field} in its manifest`);

export interface BackendReach {
    readonly onSettings: (listener: (keys: readonly string[]) => void) => Disposable;
    readonly workspace: Omit<ExtensionServerApi["workspace"], "document">;
    readonly events: ExtensionServerApi["events"];
    readonly work: ExtensionServerApi["work"];
    readonly exec: ExtensionServerApi["exec"];
    readonly activity: ExtensionServerApi["activity"];
    readonly identity: ExtensionServerApi["identity"];
    // Ends the event stream; holds belong to their holders.
    readonly close: () => void;
}

/**
 * The reach `declared` grants one extension, over `request` (its token on every call). The stream asks for every event
 * kind the manifest declares: the daemon refuses a kind it does not, and one from before them ignores the question.
 */
export const createBackendReach = (id: string, request: DaemonRequest, declared: ExtensionDeclaredReach, log: (message: string) => void): BackendReach => {
    const kinds = declared.events.length === 0 ? "" : `?${EXTENSION_EVENTS_KINDS_PARAM}=${declared.events.join(",")}`;
    const hub = createEventHub((signal) => request(`${extensionEventsUrl()}${kinds}`, { signal }), log);
    return {
        onSettings: (listener) => hub.subscribe("settings", listener),
        workspace: {
            onDidChangeFiles: (listener) => hub.subscribe("files", listener),
            onDidChangeRefs: (listener) => hub.subscribe("refs", listener),
            onDidChangeRepos: (listener) => hub.subscribe("repos", listener),
        },
        events: {
            onRunSettled: (listener) => {
                if (!declared.events.includes("run")) {
                    throw undeclared(id, "listened for its conversations' runs (`run`) without declaring it", "permissions.events");
                }
                return hub.subscribe("run", listener);
            },
            onActivity: (listener) => {
                if (!declared.events.includes("activity")) {
                    throw undeclared(id, "listened for the sandbox's activity (`activity`) without declaring it", "permissions.events");
                }
                return hub.subscribe("activity", listener);
            },
            onCi: (listener) => {
                if (!declared.events.includes("ci")) {
                    throw undeclared(id, "listened for the CI feed (`ci`) without declaring it", "permissions.events");
                }
                return hub.subscribe("ci", listener);
            },
            onDevices: (listener) => {
                if (!declared.events.includes("devices")) {
                    throw undeclared(id, "listened for the owner's connected computers (`devices`) without declaring it", "permissions.events");
                }
                return hub.subscribe("devices", listener);
            },
        },
        work: {
            hold: (label) => {
                if (!declared.work) {
                    throw undeclared(id, `held work ("${label}") without declaring it`, "permissions.work");
                }
                return holdWork(request, { label }, log);
            },
            at: (at, label, run) => {
                if (!declared.work) {
                    throw undeclared(id, `promised work ("${label}") without declaring it`, "permissions.work");
                }
                return promiseWork(request, { label, at: Math.round(at) }, run, log);
            },
        },
        exec: async (argv, options = {}) => {
            const workload = options.class ?? "command";
            if (!declared.exec.includes(workload)) {
                throw undeclared(id, `ran a command in the ${workload} class without declaring it`, "permissions.exec");
            }
            return execThrough(request, argv, options);
        },
        activity: {
            append: async (row) => {
                const answered = await request(extensionActivityUrl(), {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(row satisfies ExtensionActivity),
                });
                if (!answered.ok) {
                    throw new Error(`daemon answered ${answered.status} for POST ${extensionActivityUrl()}: ${(await answered.text()).slice(0, 300)}`);
                }
            },
        },
        identity: {
            document: async () => answerWith(SandboxIdentitySchema, await request(extensionIdentityUrl()), "GET", extensionIdentityUrl()),
            sign: async (purpose, payload) => {
                if (!declared.identity.includes("sign")) {
                    throw undeclared(id, `signed a record ("${purpose}") as the sandbox without declaring it`, `permissions.identity ["sign"]`);
                }
                const answered = await request(extensionIdentitySignUrl(), {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ purpose, payload } satisfies ExtensionIdentitySign),
                });
                return answerWith(ExtensionIdentitySignedSchema, answered, "POST", extensionIdentitySignUrl());
            },
        },
        close: hub.close,
    };
};
