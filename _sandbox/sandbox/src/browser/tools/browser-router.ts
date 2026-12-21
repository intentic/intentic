import type { ChildProcess } from "node:child_process";
import { spawnAs } from "../../workload/workload-class.js";
import { z } from "zod";
import { errorMessage } from "@intentic/base/errors";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { onMessages, PROTOCOL_VERSION, ROUTER_CLIENT } from "./browser-schema-cache.js";
import { networkCallOf, networkCallRefusal, redactNetworkAnswer } from "./network-redaction.js";
import { lockedRefusal, maskLocked } from "./page/card-entry-lock.js";
import { placeArtifact, placedNote, SCREENSHOT_VERB, writesFilename } from "../cast/browser-artifacts.js";
import { describeBoundedWait, pauseOf, sendBoundingWait } from "./bounded-wait.js";
import { callRouteOf, unroutedReason, withAccountParameter, withSignedInDoor } from "./account-hosts.js";
import { createPageFeedback, withPageFeedbackSchemas } from "./page/page-feedback.js";
import { fileUrlRefusal, withSandboxNotes } from "./tool-notes.js";
import { settleTargets } from "./element-targets.js";
import { callWebmcp, WEBMCP_CALL_SCHEMA, WEBMCP_CALL_TOOL, type WebmcpTarget, webmcpTargetOf } from "./webmcp-call.js";
import { appAttachmentOf, type AttachRouter } from "./apps/app-attach.js";
import type { ScreenBrowserGate } from "./apps/screen-browser-gate.js";
import type { EndBrowser } from "../sessions/session-store.js";
import { wantsAnnotation, withAnnotatedScreenshots, withAnnotateParameter } from "./vision/annotated-screenshot.js";

// One MCP server standing in for every browser a turn may drive, hosted in this daemon and reached over HTTP, so a
// session costs no router process of its own. Each tool takes an `account`, resolved through the turn's manifest to an
// owner whose real @playwright/mcp backend spawns on the first call naming it; an unrecognised account is refused.
// The credential-free browser is one more owner here (`web`), and the manifest's default: a call naming no account acts
// there. Until 2026-12-19 it was a server of its own, `web`, whose 34 tool schemas every turn carried beside the signed-in
// server's 32 identical ones (~7k tokens). A sole-owner manifest drops the `account` parameter and routes everything to
// that one owner: a turn with no signed-in account, whose tools would otherwise grow an argument with one legal value.
// The handshake and the tool list are answered from a schema cache, so a turn that never calls a browser tool never
// pays for one. Backends are this daemon's children and die when the turn that opened the router ends: the router is
// one of the turn's mounts (agent/tools/turn-mounts.ts), reached at the daemon's one MCP door and closed with the lease.
// Newline-delimited JSON-RPC 2.0 is the only framing the router speaks to a backend.

// One MCP tool as tools/list describes it; only the input schema is read here.
export interface McpToolSchema {
    readonly name: string;
    readonly inputSchema?: { readonly type?: string; readonly properties?: Record<string, unknown>; readonly required?: readonly string[] };
    readonly [key: string]: unknown;
}

// What a prepared owner takes to spawn: the full environment, not a delta, so a headless backend can be handed an
// environment with DISPLAY removed rather than one this process would merge its own back into.
export interface BrowserBackendSpec {
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Record<string, string>;
    // Its X display: held for the backend's whole life, since it relaunches Chromium there after a `browser_close`.
    readonly support?: BackendSupport;
}

// `hold` when the backend spawns, handed how to end it (its owner opening the profile themselves), its release once the
// process is gone. `standing` before each call to a running
// backend: one whose display died is ended and brought up again, rather than handed a call it can only fail.
export interface BackendSupport {
    readonly hold: (end: EndBrowser) => () => void;
    readonly standing: () => Promise<boolean>;
}

export type Prepared = BrowserBackendSpec | { readonly refusal: string };

// What one turn may reach: every granted id resolved to its profile owner, and each owner's reserved CDP port.
export interface RouterManifest {
    readonly accounts: Readonly<Record<string, string>>;
    readonly owners: Readonly<Record<string, { readonly port: number }>>;
    readonly soleOwner?: string;
    // The owner a call naming no `account` acts as: the credential-free browser, where the turn has it. Its schemas then
    // offer `account` as optional; with none, a call must name one.
    readonly defaultOwner?: string;
    // Laid over the prepared environment when a backend spawns: the turn's workload stamp, so the process scan
    // attributes the browser to its conversation.
    readonly backendEnv: Readonly<Record<string, string>>;
    // The conversation whose turn holds this router, written beside every screenshot it takes (screenshot-provenance.ts).
    readonly conversationId?: string | undefined;
    // Read on calls to the default owner alone: host to the signed-in account this turn holds for it (account-hosts.ts).
    // A navigation there still runs, and its answer opens by naming the account's own browser, since the credential-free
    // one shows that site's login wall and a turn reading the wall concludes the account is signed out.
    readonly coveredHosts?: Readonly<Record<string, string>>;
    // browser_connect, which points the default owner's calls at a Chromium-based app in this sandbox
    // (apps/app-attach.ts); calls naming a signed-in account still reach that account. Needs RouterDeps.attach.
    readonly appAttach?: boolean;
}

// One screenshot a backend answered for, handed to RouterDeps.screenshotTaken.
export interface RoutedScreenshot {
    readonly owner: string;
    readonly conversationId?: string | undefined;
    readonly params: Record<string, unknown> | undefined;
    readonly answer: RpcMessage;
}

export interface RouterDeps {
    readonly toolSchemas: () => Promise<readonly McpToolSchema[]>;
    // Brings one owner up: display, exit, fingerprint and config are all daemon state (browser-tools.ts).
    readonly prepare: (owner: string, port: number) => Promise<Prepared>;
    // Told of each screenshot once its backend answered, never awaited: what writes the shot's provenance beside it.
    readonly screenshotTaken?: (shot: RoutedScreenshot) => void;
    // Where a file a tool call names is written (browser-artifacts.ts placeArtifact): a backend resolves a model's
    // `filename` against its own working directory, the daemon's, which is the owner's main tree. Absent leaves names as
    // asked, for a router no workspace stands behind.
    readonly outputDir?: string;
    // Whether a path is already taken, so a reused name is numbered rather than overwriting; absent asks the disk.
    readonly taken?: (path: string) => Promise<boolean>;
    // How long a WebMCP call waits for a tool the page has not registered yet (webmcp-call.ts); absent is its default,
    // tests shorten it.
    readonly webmcpGraceMs?: number;
    // What a window castd streams answers itself (media/agent-capture.ts, media/agent-recording.ts); absent, every call
    // goes to its backend.
    readonly castd?: RouterCastd;
    // The backend attached to an app's DevTools browser socket (browser-tools.ts prepareAttachedApp); absent offers no
    // browser_connect.
    readonly attach?: (socket: string) => Promise<Prepared>;
    // The owner's own browser's site gate (apps/screen-browser-gate.ts); absent, browser_connect refuses that browser.
    readonly screenBrowser?: ScreenBrowserGate;
}

// A screenshot of the viewport and a bare pause, answered off castd when the owner's window has one (undefined sends
// the call to the backend as before); and the turn's browsing, told of each answered call and of the router's close,
// for its recording.
export interface RouterCastd {
    readonly screenshot: (owner: string, params: NonNullable<RpcMessage["params"]>) => Promise<RpcMessage["result"] | undefined>;
    readonly pause: (owner: string, seconds: number) => Promise<RpcMessage["result"] | undefined>;
    readonly browsed: (owner: string, conversationId: string | undefined) => void;
    readonly closed: (conversationId: string | undefined) => void;
}

// Tells the turn's recording of a call that answered while the router is open: one answering after the close is past
// the turn's end, which has kept the recording already, and would start one nothing ends.
const tellBrowsed = (castd: RouterCastd | undefined, open: boolean, owner: string, conversationId: string | undefined): void => {
    if (open) {
        castd?.browsed(owner, conversationId);
    }
};

// The answer castd gives a call, or undefined for one it does not take (anything but a viewport screenshot or a bare
// pause, or a window it does not stream).
const castdAnswer = async (castd: RouterCastd | undefined, owner: string, params: NonNullable<RpcMessage["params"]>): Promise<RpcMessage | undefined> => {
    // A numbered screenshot is the backend's picture of the page its snapshot measured (vision/annotated-screenshot.ts).
    if (castd === undefined || wantsAnnotation(params)) {
        return undefined;
    }
    const pause = pauseOf(params);
    const result = params["name"] === SCREENSHOT_VERB ? await castd.screenshot(owner, params) : pause === undefined ? undefined : await castd.pause(owner, pause);
    return result === undefined ? undefined : { jsonrpc: "2.0", result };
};

// ---- one owner's lazily spawned real server --------------------------------------------------------------------

interface Backend {
    readonly child: ChildProcess;
    readonly support: BackendSupport | undefined;
    // Backend-side request id to the resolver of its answer.
    readonly pending: Map<number, (message: RpcMessage) => void>;
    nextId: number;
    // Settles once the replayed handshake is answered; calls wait on it rather than queueing lines by hand.
    readonly ready: Promise<void>;
    // Why it is gone, or going: what every call it still owes is answered with. Undefined while it runs.
    ended: string | undefined;
}

// How long an ended backend gets to close its Chromium, which writes the profile's cookies out, before it is killed.
const END_TIMEOUT_MS = 10_000;

const endProcess = (child: ChildProcess): Promise<void> =>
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

const rpcError = (id: RpcMessage["id"], code: number, message: string): RpcMessage => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// A refusal is a tool result, not a JSON-RPC error: the model reads the sentence and picks another account or waits.
const toolRefusal = (id: RpcMessage["id"], text: string): RpcMessage => ({
    jsonrpc: "2.0",
    id: id ?? null,
    result: { content: [{ type: "text", text }], isError: true },
});

// One message written to a backend.
const sendTo = (backend: Backend, message: RpcMessage): void => {
    try {
        backend.child.stdin?.write(`${JSON.stringify(message)}\n`);
    } catch {
        // allow(silent-catch): the backend went away mid-write; its exit handler answers everything it still owed.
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

const ContentAnswerSchema = z.looseObject({ content: z.array(z.unknown()) });

// A call naming a file its tool writes (browser-artifacts.ts writesFilename says which do).
const WritingCallSchema = z.looseObject({ name: z.string().refine(writesFilename), arguments: z.looseObject({ filename: z.string().min(1) }) });

// The call as it goes to the backend, and what the agent is told when its file was moved.
interface Placement {
    readonly params: NonNullable<RpcMessage["params"]>;
    readonly note?: string;
}

// A written file's name moved into the output dir (placeArtifact); every other call, and every call of a router with no
// output dir, as it came.
const placeWrittenFile = async (
    params: NonNullable<RpcMessage["params"]>,
    outputDir: string | undefined,
    taken?: (path: string) => Promise<boolean>,
): Promise<Placement> => {
    const writing = outputDir === undefined ? undefined : WritingCallSchema.safeParse(params);
    if (outputDir === undefined || writing?.success !== true) {
        return { params };
    }
    const asked = writing.data.arguments.filename;
    const placed = await placeArtifact(outputDir, asked, taken);
    if (placed === asked) {
        return { params };
    }
    return { params: { ...params, arguments: { ...writing.data.arguments, filename: placed } }, note: placedNote(asked, placed, outputDir) };
};

// The tool's answer with one more text block saying where its file went; an answer carrying no content list (an error)
// goes back as it came.
const withPlacedNote = (answer: RpcMessage, note: string | undefined): RpcMessage => {
    const result = ContentAnswerSchema.safeParse(answer.result);
    if (note === undefined || !result.success) {
        return answer;
    }
    return { ...answer, result: { ...result.data, content: [...result.data.content, { type: "text", text: note }] } };
};

export { WEBMCP_CALL_TOOL } from "./webmcp-call.js";
export { createSchemaCache } from "./browser-schema-cache.js";

// A tool call's params, and its arguments, as the router reads and sends them.
type CallParams = NonNullable<RpcMessage["params"]>;

// The call as the backend should get it, and the page tool it names when it is a WebMCP call (webmcp-call.ts), which
// travels under a `webmcp_`-prefixed name so a page cannot name one of the backend's own tools through it.
interface BackendCall {
    readonly asked: CallParams;
    readonly webmcp?: WebmcpTarget;
}

// The call with its arguments less `account`: a WebMCP call as its page tool, any other with its element targets
// settled (element-targets.ts); or why it goes nowhere, which costs no bring-up.
const backendCallOf = (listed: readonly McpToolSchema[], call: CallParams, args: CallParams): BackendCall | { readonly refusal: string } => {
    const webmcp = webmcpTargetOf(listed, call, args);
    if (webmcp !== undefined) {
        return "refusal" in webmcp ? webmcp : { asked: { ...call, name: webmcp.backendName, arguments: webmcp.params }, webmcp };
    }
    const targeted = settleTargets(
        listed.find((tool) => tool.name === call["name"]),
        args,
    );
    return "refusal" in targeted ? targeted : { asked: { ...call, arguments: targeted.args } };
};

// The router's line to one owner's backend once it is up: one tools/call sent on it, or why it would not come up.
type BackendLine = { readonly send: (params: CallParams, signal?: AbortSignal) => Promise<RpcMessage> } | { readonly refusal: string };

// What forward needs of its router: its line to a backend, and the client ids mapped to the backend calls they became.
interface Wire {
    readonly request: (backend: Backend, method: string, params: RpcMessage["params"]) => { readonly id: number; readonly answer: Promise<RpcMessage> };
    readonly send: (backend: Backend, message: RpcMessage) => void;
    readonly inflight: Map<string | number, { readonly backend: Backend; readonly id: number }>;
}

// One tools/call sent to a backend and its answer awaited, with the client's id mapped to it so a cancellation chases
// it, and a client that hangs up cancelling it.
const forward = async (wire: Wire, backend: Backend, params: NonNullable<RpcMessage["params"]>, clientId: RpcMessage["id"], signal: AbortSignal | undefined): Promise<RpcMessage> => {
    const sent = wire.request(backend, "tools/call", params);
    if (clientId !== undefined && clientId !== null) {
        wire.inflight.set(clientId, { backend, id: sent.id });
    }
    // A cancelled call is answered here and now: the backend sends nothing for a request it was told to drop (the MCP
    // SDK's cancellation), so awaiting its answer would wait for the backend's exit.
    let hangUp = (): void => undefined;
    const cancelled = new Promise<RpcMessage>((resolve) => {
        hangUp = (): void => {
            wire.send(backend, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: sent.id, reason: "client went away" } });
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
        if (clientId !== undefined && clientId !== null) {
            wire.inflight.delete(clientId);
        }
    }
};

// What an attached app (apps/app-attach.ts) reaches of its router: a line to one backend, ending one backend's process (for an
// attached app its @playwright/mcp, never the app itself), and whether the router is closed.
const attachRouterOf = (backends: Map<string, Backend>, line: AttachRouter["line"], closed: () => boolean): AttachRouter => ({
    line,
    end: (owner) => {
        backends.get(owner)?.child.kill("SIGTERM");
        backends.delete(owner);
    },
    closed,
});

export interface BrowserRouter {
    // Answers one client message; undefined for a notification, which expects none. `signal` is the HTTP request's
    // own: a client that hung up takes its in-flight call with it.
    readonly handle: (message: RpcMessage, signal?: AbortSignal) => Promise<RpcMessage | undefined>;
    // Kills every backend; later calls are refused, not respawned.
    readonly close: () => void;
    // Owners whose backend is running now; for tests and the hub's accounting.
    readonly live: () => readonly string[];
}

export const createBrowserRouter = (manifest: RouterManifest, deps: RouterDeps): BrowserRouter => {
    const backends = new Map<string, Backend>();
    // Snapshots cut as asked, actions answered with what they changed, a covered element refused at once (page/).
    const pages = createPageFeedback(deps.outputDir);
    // Owner to the bring-up in flight, so two racing first calls prepare, and spawn, once.
    const preparing = new Map<string, Promise<{ readonly backend: Backend } | { readonly refusal: string }>>();
    // Client request id to the backend call it became, so a cancellation chases its call.
    const inflight = new Map<string | number, { readonly backend: Backend; readonly id: number }>();
    let clientInitialize: Record<string, unknown> | undefined;
    let closed = false;
    // An app browser_connect attached this server to (apps/app-attach.ts): its backend is one more owner here, under its own key.
    const app = appAttachmentOf(manifest.appAttach === true ? deps.attach : undefined, manifest.conversationId, deps.screenBrowser);

    // The environment arrives whole from the prepare step, not merged over the daemon's: a headless backend needs
    // DISPLAY absent, which a merge could not express.
    const spawnBackend = (owner: string, spec: BrowserBackendSpec): Backend => {
        // A service: the browser it drives is restarted on the next call, and Chromium raises its own renderers above it.
        const child = spawnAs({ class: "service" }, spec.command, [...spec.args], { env: { ...spec.env, ...manifest.backendEnv }, stdio: ["pipe", "pipe", "ignore"] });
        let markReady: () => void = () => undefined;
        const backend: Backend = {
            child,
            support: spec.support,
            pending: new Map(),
            nextId: 1,
            ready: new Promise((resolve) => (markReady = resolve)),
            ended: undefined,
        };
        backends.set(owner, backend);
        // Forgotten before its process is gone, so the next call prepares afresh and hears that the profile is taken.
        const unhold = spec.support?.hold((reason) => {
            backend.ended = `${owner}: ${reason}`;
            if (backends.get(owner) === backend) {
                backends.delete(owner);
            }
            return endProcess(child);
        });
        const gone = (): void => {
            unhold?.();
            if (backends.get(owner) === backend) {
                backends.delete(owner);
            }
            backend.ended ??= `${owner}: the browser exited mid-call`;
            markReady();
            for (const [id, resolve] of backend.pending) {
                resolve(rpcError(id, -32603, backend.ended));
            }
            backend.pending.clear();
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
            clientInitialize ?? { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: ROUTER_CLIENT },
        ).answer.then(() => {
            sendTo(backend, { jsonrpc: "2.0", method: "notifications/initialized" });
            markReady();
        });
        return backend;
    };

    // One prepare per owner even under concurrent calls; a refused owner is not remembered as refused, since the
    // reason (a login window open, an exit still dialling) can pass before the turn ends.
    const backendFor = async (owner: string, port: number): Promise<{ readonly backend: Backend } | { readonly refusal: string }> => {
        const existing = backends.get(owner);
        if (existing !== undefined) {
            if (existing.support === undefined || (await existing.support.standing())) {
                return { backend: existing };
            }
            // Every browser it launched would die on "Missing X server": ended, and brought up again below.
            if (backends.get(owner) === existing) {
                backends.delete(owner);
                existing.child.kill("SIGTERM");
            }
            // A racing call already brought its replacement up while this one was checking.
            const replaced = backends.get(owner);
            if (replaced !== undefined) {
                return { backend: replaced };
            }
        }
        const pending = preparing.get(owner);
        if (pending !== undefined) {
            return pending;
        }
        const started = (app.prepare(owner) ?? deps.prepare(owner, port))
            .catch((error: unknown) => ({ refusal: `${owner}: that browser could not be started (${errorMessage(error)})` }))
            .then((prepared) => {
                if ("refusal" in prepared) {
                    return prepared;
                }
                if (closed) {
                    return { refusal: `${owner}: this turn's browsers are already closed` };
                }
                return { backend: spawnBackend(owner, prepared) };
            })
            .finally(() => preparing.delete(owner));
        preparing.set(owner, started);
        return started;
    };

    const granted = (): string => Object.keys(manifest.accounts).join(", ");

    // An owner's backend, brought up if it is not, and one tools/call sent on it under the client's id.
    const lineFor = async (owner: string, port: number, clientId: RpcMessage["id"], signal: AbortSignal | undefined): Promise<BackendLine> => {
        const ready = await backendFor(owner, port);
        if ("refusal" in ready) {
            return ready;
        }
        await ready.backend.ready;
        if (ready.backend.ended !== undefined) {
            return { refusal: ready.backend.ended };
        }
        return { send: (sent: CallParams, bound: AbortSignal | undefined = signal) => forward({ request: requestOf, send: sendTo, inflight }, ready.backend, sent, clientId, bound) };
    };

    const attachRouter = attachRouterOf(backends, lineFor, () => closed);

    const call = async (message: RpcMessage, signal: AbortSignal | undefined): Promise<RpcMessage> => {
        // `account` is stripped either way: a sole-owner router never declared it, so one passed anyway is noise the
        // real server would reject.
        const { account, ...rest } = (message.params?.["arguments"] ?? {}) as Record<string, unknown>;
        const route = callRouteOf(manifest, app, message.params?.["name"], account);
        const attaching = await route.attachment.handle(message, attachRouter, signal);
        if (attaching !== undefined) {
            return attaching;
        }
        const owner = route.standIn.owner() ?? route.named;
        const reserved = owner === undefined ? undefined : (manifest.owners[owner] ?? app.reserved(owner));
        if (owner === undefined || reserved === undefined) {
            return toolRefusal(message.id, unroutedReason(route.account, granted()));
        }
        if (closed) {
            return toolRefusal(message.id, "this turn's browsers are already closed");
        }
        // allow(silent-catch): an unreadable list holds no tool to read a call against, so it goes on as asked and meets
        // whatever broke the list on its way to the backend, which reports it there.
        const shaped = backendCallOf(await deps.toolSchemas().catch(() => []), message.params ?? {}, rest);
        if ("refusal" in shaped) {
            return toolRefusal(message.id, shaped.refusal);
        }
        const { webmcp } = shaped;
        // A file the call writes goes where every runtime's files go, whatever name the model gave it.
        const { params, note } = await placeWrittenFile(shaped.asked, deps.outputDir, deps.taken);
        // Screened here, for every owner, since this is the one place every browser's answer passes (network-redaction.ts
        // says what is cut and why `web` is not exempt), as is a file:// navigation (tool-notes.ts). A refused call costs
        // no bring-up.
        const network = networkCallOf(params);
        // A page a card's details were typed into is not read back until it loads another document (page/card-entry-lock.ts).
        const refusal = lockedRefusal(owner, String(message.params?.["name"] ?? "")) ?? (network === undefined ? fileUrlRefusal(params) : networkCallRefusal(network));
        if (refusal !== undefined) {
            return toolRefusal(message.id, refusal);
        }
        // The first call for an owner waits on its bring-up; other requests are separate HTTP calls, so a second
        // account's call is not stuck behind the first one's Chromium starting.
        const ready = await lineFor(owner, reserved.port, message.id, signal);
        if ("refusal" in ready) {
            return toolRefusal(message.id, ready.refusal);
        }
        // A numbered screenshot is several backend calls (vision/annotated-screenshot.ts); a page tool is looked up in the
        // page as it stands (webmcp-call.ts); a timed text wait answers the moment the text is there (bounded-wait.ts).
        const toBackend = withAnnotatedScreenshots(ready.send, deps.outputDir);
        const answer =
            webmcp === undefined
                ? ((await castdAnswer(deps.castd, owner, params)) ??
                  (await pages.send(owner, params, (sent) => sendBoundingWait(sent, signal, toBackend), toBackend)))
                : await callWebmcp(webmcp, params, toBackend, deps.webmcpGraceMs);
        if (webmcp === undefined && message.params?.["name"] === SCREENSHOT_VERB && answer.error === undefined) {
            deps.screenshotTaken?.({ owner, conversationId: manifest.conversationId, params: message.params, answer });
        }
        tellBrowsed(deps.castd, !closed, owner, manifest.conversationId);
        const steered = withSignedInDoor(route.coveredHosts(owner), message.params, withPlacedNote(route.standIn.noted(answer), note));
        return { ...maskLocked(owner, network === undefined ? steered : redactNetworkAnswer(network, steered)), id: message.id ?? null };
    };

    const handle = async (message: RpcMessage, signal?: AbortSignal): Promise<RpcMessage | undefined> => {
        switch (message.method) {
            case "initialize":
                clientInitialize = message.params;
                return {
                    jsonrpc: "2.0",
                    id: message.id ?? null,
                    result: {
                        protocolVersion: (message.params?.["protocolVersion"] as string | undefined) ?? PROTOCOL_VERSION,
                        capabilities: { tools: {} },
                        serverInfo: { name: "intentic-browser", version: "1.0.0" },
                    },
                };
            case "ping":
                return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
            // Answered from the schema cache: the tool list is what a client needs before it can call anything, and
            // paying a browser to learn it is the cost the router exists to avoid.
            case "tools/list":
                try {
                    const probed = await deps.toolSchemas();
                    const listed = withAnnotateParameter(withSandboxNotes(describeBoundedWait(probed)));
                    const tools = app.tools(listed.some((tool) => tool.name === WEBMCP_CALL_TOOL) ? listed : [...listed, WEBMCP_CALL_SCHEMA]);
                    return {
                        jsonrpc: "2.0",
                        id: message.id ?? null,
                        result: { tools: withPageFeedbackSchemas(manifest.soleOwner !== undefined ? tools : withAccountParameter(tools, manifest.defaultOwner)) },
                    };
                } catch (error) {
                    return rpcError(message.id, -32603, `browser tools unavailable: ${errorMessage(error)}`);
                }
            case "tools/call":
                return call(message, signal);
            // A call whose backend is still being prepared has sent nothing to cancel; it lands when the backend does.
            case "notifications/cancelled": {
                const route = inflight.get(message.params?.["requestId"] as string | number);
                if (route !== undefined) {
                    sendTo(route.backend, { ...message, params: { ...message.params, requestId: route.id } });
                }
                return undefined;
            }
            default:
                // Other notifications (initialized, progress) need nothing from a router; any other request is a
                // question only a specific backend could answer, and nothing here says which one.
                return message.id === undefined ? undefined : rpcError(message.id, -32601, `unsupported method "${String(message.method)}"`);
        }
    };

    return {
        handle,
        close: () => {
            closed = true;
            app.close();
            deps.castd?.closed(manifest.conversationId);
            for (const backend of backends.values()) {
                backend.child.kill("SIGTERM");
            }
            backends.clear();
        },
        live: () => [...backends.keys()],
    };
};

// Makes one turn's router: the turn's lease owns it from there, and closes it when the turn ends.
export type BrowserRouterFactory = (manifest: RouterManifest) => BrowserRouter;
