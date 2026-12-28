import type { ChildProcess } from "node:child_process";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { spawnAs } from "../../../workload/workload-class.js";
import { type AgentBrowser, listRunning } from "../../sessions/sharing/running-browsers.js";
import { onMessages, PROTOCOL_VERSION, ROUTER_CLIENT } from "./browser-schema-cache.js";

// One owner's real @playwright/mcp server, a child of this daemon the router (browser-router.ts) spawns on the first call
// naming that owner: its process, the JSON-RPC line to it, and what it answers once it is gone.

// What a prepared owner takes to spawn: the full environment, not a delta, so a headless backend can be handed an
// environment with DISPLAY removed rather than one this process would merge its own back into.
export interface BrowserBackendSpec {
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Record<string, string>;
    // Its X display: held for the backend's whole life, since it relaunches Chromium there after a `browser_close`.
    readonly support?: BackendSupport;
}

// `hold` when the backend spawns, handed what it is to others who want its profile; its release once the process is gone.
// `standing` before each call to a running backend: one whose display died is ended and brought up again, rather than
// handed a call it can only fail.
export interface BackendSupport {
    readonly hold: (browser: AgentBrowser) => () => void;
    readonly standing: () => Promise<boolean>;
}

export type Prepared = BrowserBackendSpec | { readonly refusal: string };

export interface Backend {
    readonly child: ChildProcess;
    readonly support: BackendSupport | undefined;
    // Backend-side request id to the resolver of its answer.
    readonly pending: Map<number, (message: RpcMessage) => void>;
    nextId: number;
    // Settles once the replayed handshake is answered; calls wait on it rather than queueing lines by hand.
    readonly ready: Promise<void>;
    // Why it is gone, or going: what every call it still owes is answered with. Undefined while it runs.
    ended: string | undefined;
    // When its agent last used it; undefined until a call of its own has been answered.
    usedAt: number | undefined;
    // Told after each of its calls (AgentBrowser.onAnswered).
    readonly answered: Set<() => void>;
    // Settles once its process is gone, and its Chromium with it.
    readonly exited: Promise<void>;
}

// How long an ended backend gets to close its Chromium, which writes the profile's cookies out, before it is killed.
const END_TIMEOUT_MS = 10_000;

export const endProcess = (child: ChildProcess): Promise<void> =>
    new Promise((resolve) => {
        // No pid is a process that never started.
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
        }
        const overdue = setTimeout(() => child.kill("SIGKILL"), END_TIMEOUT_MS);
        child.once("exit", () => {
            clearTimeout(overdue);
            resolve();
        });
        child.kill("SIGTERM");
    });

// Answers every call a backend still owes with why it is gone.
const answerOwed = (backend: Backend, why: string): void => {
    for (const [id, resolve] of backend.pending) {
        resolve(rpcError(id, -32603, why));
    }
    backend.pending.clear();
};

// A backend as those outside its turn see it, to end it: whoever wants its profile (agent-browsers.ts), and its window's
// closing (running-browsers.ts). Forgotten before its process is gone, so the next call prepares afresh.
const heldAs = (owner: string, backend: Backend, host: BackendHost): AgentBrowser => ({
    pid: backend.child.pid,
    conversationId: host.conversationId,
    idleMs: () => (backend.usedAt === undefined || backend.pending.size > 0 ? undefined : Date.now() - backend.usedAt),
    onAnswered: (answered) => {
        backend.answered.add(answered);
        return () => backend.answered.delete(answered);
    },
    end: (reason) => {
        backend.ended ??= `${owner}: this browser was closed because ${reason}. Calling again opens a new one, or says why it cannot.`;
        host.forget(backend, backend.usedAt === undefined ? undefined : reason);
        // Before it is told to go: it answers a call under way itself as it closes, with an error that says nothing of why.
        answerOwed(backend, backend.ended);
        return endProcess(backend.child);
    },
});

export const rpcError = (id: RpcMessage["id"], code: number, message: string): RpcMessage => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// One message written to a backend.
export const sendTo = (backend: Backend, message: RpcMessage): void => {
    try {
        backend.child.stdin?.write(`${JSON.stringify(message)}\n`);
    } catch {
        // the backend went away mid-write; its exit handler answers everything it still owed.
    }
};

// One request to a backend, and its answer.
const requestOf = (
    backend: Backend,
    method: string,
    params: Record<string, unknown> | undefined,
): { readonly id: number; readonly answer: Promise<RpcMessage> } => {
    const id = backend.nextId++;
    // One tool call can be several requests, and its browser can go between two: nothing would answer the later one.
    if (backend.ended !== undefined) {
        return { id, answer: Promise.resolve(rpcError(id, -32603, backend.ended)) };
    }
    const answer = new Promise<RpcMessage>((resolve) => backend.pending.set(id, resolve));
    sendTo(backend, { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    return { id, answer };
};

// What a router brings to a backend it spawns.
export interface BackendHost {
    // Laid over the prepared environment (RouterManifest.backendEnv).
    readonly env: Readonly<Record<string, string>>;
    readonly conversationId: string | undefined;
    // The DevTools port its Chromium opens; undefined for an attached app, which is not this daemon's to end.
    readonly port: number | undefined;
    // The client's own initialize params, replayed to the backend; undefined before it sent any.
    readonly initialize: Record<string, unknown> | undefined;
    // The backend is gone, or going: the next call is to prepare afresh. `lost` says why, for one its agent had used that
    // was closed from outside its turn.
    readonly forget: (backend: Backend, lost?: string) => void;
}

// The environment arrives whole from the prepare step, not merged over the daemon's: a headless backend needs DISPLAY
// absent, which a merge could not express.
export const spawnBackend = (owner: string, spec: BrowserBackendSpec, host: BackendHost): Backend => {
    // A service: the browser it drives is restarted on the next call, and Chromium raises its own renderers above it.
    const child = spawnAs({ class: "service" }, spec.command, [...spec.args], { env: { ...spec.env, ...host.env }, stdio: ["pipe", "pipe", "ignore"] });
    let markReady: () => void = () => undefined;
    let markExited: () => void = () => undefined;
    const backend: Backend = {
        child,
        support: spec.support,
        pending: new Map(),
        nextId: 1,
        ready: new Promise((resolve) => (markReady = resolve)),
        ended: undefined,
        usedAt: undefined,
        answered: new Set(),
        exited: new Promise((resolve) => (markExited = resolve)),
    };
    const seen = heldAs(owner, backend, host);
    const unlist = host.port === undefined ? undefined : listRunning(host.port, seen);
    const unhold = spec.support?.hold(seen);
    const gone = (): void => {
        unlist?.();
        unhold?.();
        host.forget(backend);
        backend.ended ??= `${owner}: the browser exited mid-call`;
        markReady();
        markExited();
        answerOwed(backend, backend.ended);
    };
    child.on("error", gone);
    child.on("exit", gone);
    if (child.stdout !== null) {
        onMessages(child.stdout, (message) => {
            // A backend-initiated request (elicitation, sampling) has no client to reach over a stateless HTTP
            // answer; refused, so the backend doesn't wait on it forever.
            if (message.method !== undefined) {
                if (message.id !== undefined) {
                    sendTo(backend, rpcError(message.id, -32601, `"${message.method}" is not relayed by the browser router`));
                }
                return;
            }
            const resolve = typeof message.id === "number" ? backend.pending.get(message.id) : undefined;
            if (resolve !== undefined) {
                backend.pending.delete(message.id as number);
                resolve(message);
            }
        });
    }
    // Replays the handshake the router already answered, so the backend believes it began the conversation; the
    // client's own initialize params ride along.
    void requestOf(
        backend,
        "initialize",
        host.initialize ?? { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: ROUTER_CLIENT },
    ).answer.then(() => {
        sendTo(backend, { jsonrpc: "2.0", method: "notifications/initialized" });
        markReady();
    });
    return backend;
};

// Client request ids mapped to the backend calls they became, so a cancellation chases its call.
export type Inflight = Map<string | number, { readonly backend: Backend; readonly id: number }>;

// One tools/call sent to a backend and its answer awaited, with the client's id mapped to it so a cancellation chases
// it, and a client that hangs up cancelling it.
export const forward = async (
    inflight: Inflight,
    backend: Backend,
    params: NonNullable<RpcMessage["params"]>,
    clientId: RpcMessage["id"],
    signal: AbortSignal | undefined,
): Promise<RpcMessage> => {
    const sent = requestOf(backend, "tools/call", params);
    if (clientId !== undefined && clientId !== null) {
        inflight.set(clientId, { backend, id: sent.id });
    }
    // A cancelled call is answered here and now: the backend sends nothing for a request it was told to drop (the MCP
    // SDK's cancellation), so awaiting its answer would wait for the backend's exit.
    let hangUp = (): void => undefined;
    const cancelled = new Promise<RpcMessage>((resolve) => {
        hangUp = (): void => {
            sendTo(backend, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: sent.id, reason: "client went away" } });
            backend.pending.delete(sent.id);
            resolve(rpcError(clientId, -32800, "the call was cancelled"));
        };
    });
    if (signal?.aborted === true) {
        hangUp();
    }
    signal?.addEventListener("abort", hangUp, { once: true });
    try {
        return await Promise.race([sent.answer, cancelled]);
    } finally {
        signal?.removeEventListener("abort", hangUp);
        backend.usedAt = Date.now();
        backend.answered.forEach((answered) => answered());
        if (clientId !== undefined && clientId !== null) {
            inflight.delete(clientId);
        }
    }
};
