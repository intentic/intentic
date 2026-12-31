import { z } from "zod";
import { errorMessage } from "@intentic/base/errors";
import { isRecord } from "@intentic/base/escape";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { type Backend, type BrowserBackendSpec, endProcess, forward, type Inflight, type Prepared, rpcError, sendTo, spawnBackend } from "./backend/browser-backend.js";
import { PROTOCOL_VERSION } from "./backend/browser-schema-cache.js";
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
    // The site gate of the browser on the owner's screen (apps/screen-browser-gate.ts); absent, browser_connect refuses that browser.
    readonly screenBrowser?: ScreenBrowserGate | undefined;
}

// A screenshot of the viewport and a bare pause, answered off castd when the owner's window has one (undefined sends
// the call to the backend as before); and the turn's browsing, told of each answered call, of the router's close, and
// of one of its browsers ending before it, for its recording.
export interface RouterCastd {
    readonly screenshot: (owner: string, params: NonNullable<RpcMessage["params"]>) => Promise<RpcMessage["result"] | undefined>;
    readonly pause: (owner: string, seconds: number) => Promise<RpcMessage["result"] | undefined>;
    readonly browsed: (owner: string, conversationId: string | undefined) => void;
    // One owner's browser ended while the turn goes on.
    readonly left: (owner: string, conversationId: string | undefined) => void;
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

// A refusal is a tool result, not a JSON-RPC error: the model reads the sentence and picks another account or waits.
const toolRefusal = (id: RpcMessage["id"], text: string): RpcMessage => ({
    jsonrpc: "2.0",
    id: id ?? null,
    result: { content: [{ type: "text", text }], isError: true },
});

const ContentAnswerSchema = z.looseObject({ content: z.array(z.unknown()) });

// A call naming a file its tool writes (browser-artifacts.ts writesFilename says which do).
const WritingCallSchema = z.looseObject({ name: z.string().refine(writesFilename), arguments: z.looseObject({ filename: z.string().min(1) }) });

// The call as it goes to the backend, and what the agent is told when its file was moved.
interface Placement {
    readonly params: NonNullable<RpcMessage["params"]>;
    readonly note?: string;
}

const isString = <T>(value: T): value is Extract<T, string> => typeof value === "string";
const typeofNumber = <T>(value: T): value is Extract<T, number> => typeof value === "number";

// A written file's name moved into the output dir (placeArtifact); every other call, and every call of a router with no
// output dir, as it came.
const placeWrittenFile = async (
    params: NonNullable<RpcMessage["params"]>,
    outputDir: string | undefined,
    taken?: (path: string) => Promise<boolean>,
): Promise<Placement> => {
    if (outputDir === undefined) {
        return { params };
    }
    const name = params["name"];
    const args = params["arguments"];
    if (!isString(name) || !writesFilename(name) || !isRecord(args) || !isString(args["filename"])) {
        return { params };
    }
    const writing = WritingCallSchema.safeParse(params);
    if (!writing.success) {
        return { params };
    }
    const asked = writing.data.arguments.filename;
    const placed = await placeArtifact(outputDir, asked, taken);
    if (placed === asked) {
        return { params };
    }
    return { params: { ...params, arguments: { ...writing.data.arguments, filename: placed } }, note: placedNote(asked, placed, outputDir) };
};

// The tool's answer with one more text block, saying where its file went or that its browser is a new one; an answer
// carrying no content list (an error) goes back as it came.
const withNote = (answer: RpcMessage, note: string | undefined): RpcMessage => {
    const result = ContentAnswerSchema.safeParse(answer.result);
    if (note === undefined || !result.success) {
        return answer;
    }
    return { ...answer, result: { ...result.data, content: [...result.data.content, { type: "text", text: note }] } };
};

export { WEBMCP_CALL_TOOL } from "./webmcp-call.js";
export { createSchemaCache } from "./backend/browser-schema-cache.js";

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
const backendCallOf = (
    listed: readonly McpToolSchema[],
    byName: ReadonlyMap<string, McpToolSchema>,
    call: CallParams,
    args: CallParams,
): BackendCall | { readonly refusal: string } => {
    const webmcp = webmcpTargetOf(listed, call, args);
    if (webmcp !== undefined) {
        return "refusal" in webmcp ? webmcp : { asked: { ...call, name: webmcp.backendName, arguments: webmcp.params }, webmcp };
    }
    const toolName = call["name"];
    const targeted = settleTargets(isString(toolName) ? byName.get(toolName) : undefined, args);
    return "refusal" in targeted ? targeted : { asked: { ...call, arguments: targeted.args } };
};

// The router's line to one owner's backend once it is up: one tools/call sent on it, or why it would not come up.
type BackendLine = { readonly send: (params: CallParams, signal?: AbortSignal) => Promise<RpcMessage> } | { readonly refusal: string };

// What an attached app (apps/app-attach.ts) reaches of its router: a line to one backend, ending one backend's process (for an
// attached app its @playwright/mcp, never the app itself), and whether the router is closed.
const attachRouterOf = (backends: Map<string, Backend>, line: AttachRouter["line"], closed: () => boolean): AttachRouter => ({
    line,
    end: (owner) => {
        const ended = backends.get(owner);
        backends.delete(owner);
        if (ended !== undefined) {
            void endProcess(ended.child);
        }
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
    // Owner to why its browser was closed from outside the turn, until the call that opens the next one has said so.
    const losses = new Map<string, string>();
    // Owner to its last browser's process going: the next one opens the same DevTools port, which that one still has.
    const exits = new Map<string, Promise<void>>();
    // Snapshots cut as asked, actions answered with what they changed, a covered element refused at once (page/).
    const pages = createPageFeedback(deps.outputDir);
    // Owner to the bring-up in flight, so two racing first calls prepare, and spawn, once.
    const preparing = new Map<string, Promise<{ readonly backend: Backend } | { readonly refusal: string }>>();
    const inflight: Inflight = new Map();
    let clientInitialize: Record<string, unknown> | undefined;
    let closed = false;
    // Cached once per router after the first successful schema read so every tools/call avoids re-probing runtime paths and scanning the schema list.
    let cachedSchemas: Promise<{ readonly list: readonly McpToolSchema[]; readonly byName: ReadonlyMap<string, McpToolSchema> }> | undefined;
    const schemas = () => {
        cachedSchemas ??= deps
            .toolSchemas()
            .then((list) => ({ list, byName: new Map(list.map((tool) => [tool.name, tool] as const)) }))
            .catch((cause) => {
                cachedSchemas = undefined;
                throw cause;
            });
        return cachedSchemas;
    };
    // An app browser_connect attached this server to (apps/app-attach.ts): its backend is one more owner here, under its own key.
    const app = appAttachmentOf(manifest.appAttach === true ? deps.attach : undefined, manifest.conversationId, deps.screenBrowser);

    // No longer the one the owner's calls go to; whether it still was.
    const letGo = (owner: string, backend: Backend): boolean => {
        if (backends.get(owner) !== backend) {
            return false;
        }
        deps.castd?.left(owner, manifest.conversationId);
        return backends.delete(owner);
    };

    const bringUp = (owner: string, spec: BrowserBackendSpec): Backend => {
        const backend = spawnBackend(owner, spec, {
            env: manifest.backendEnv,
            conversationId: manifest.conversationId,
            port: manifest.owners[owner]?.port,
            initialize: clientInitialize,
            forget: (gone, lost) => {
                letGo(owner, gone);
                exits.set(owner, gone.exited);
                if (lost !== undefined) {
                    losses.set(owner, lost);
                }
            },
        });
        // One ended as it came up, its account just taken, is not kept for the next call.
        if (backend.ended === undefined) {
            backends.set(owner, backend);
        }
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
            if (letGo(owner, existing)) {
                exits.set(owner, endProcess(existing.child));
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
        const started = (exits.get(owner) ?? Promise.resolve())
            .then(() => app.prepare(owner) ?? deps.prepare(owner, port))
            .catch((cause) => ({ refusal: `${owner}: that browser could not be started (${errorMessage(cause)})` }))
            .then((prepared) => {
                if ("refusal" in prepared) {
                    return prepared;
                }
                if (closed) {
                    return { refusal: `${owner}: this turn's browsers are already closed` };
                }
                return { backend: bringUp(owner, prepared) };
            })
            .finally(() => preparing.delete(owner));
        preparing.set(owner, started);
        return started;
    };

    const granted = (): string => Object.keys(manifest.accounts).join(", ");

    // An owner's backend, brought up if it is not, and one tools/call sent on it under the client's id. `told` is what
    // the call's answer is to say besides.
    const lineFor = async (owner: string, port: number, clientId: RpcMessage["id"], signal: AbortSignal | undefined, told: string[] = []): Promise<BackendLine> => {
        const ready = await backendFor(owner, port);
        if ("refusal" in ready) {
            return ready;
        }
        await ready.backend.ready;
        if (ready.backend.ended !== undefined) {
            return { refusal: ready.backend.ended };
        }
        // A call castd answers never reaches the backend, and is its agent using it all the same.
        ready.backend.usedAt &&= Date.now();
        const lost = losses.get(owner);
        if (losses.delete(owner)) {
            told.push(`${owner}: your last browser was closed because ${String(lost)}. This is a new one: the tabs that one had, and anything typed into them, are gone.`);
        }
        return { send: (sent: CallParams, bound: AbortSignal | undefined = signal) => forward(inflight, ready.backend, sent, clientId, bound) };
    };

    const attachRouter = attachRouterOf(backends, lineFor, () => closed);

    const call = async (message: RpcMessage, signal: AbortSignal | undefined, told: string[]): Promise<RpcMessage> => {
        // `account` is stripped either way: a sole-owner router never declared it, so one passed anyway is noise the
        // real server would reject.
        const rawArgs = message.params?.["arguments"];
        const { account, ...rest } = isRecord(rawArgs) ? rawArgs : {};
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
        // an unreadable list holds no tool to read a call against, so it goes on as asked and meets
        // whatever broke the list on its way to the backend, which reports it there.
        const loaded = await schemas().catch(() => ({ list: [] as readonly McpToolSchema[], byName: new Map<string, McpToolSchema>() }));
        const shaped = backendCallOf(loaded.list, loaded.byName, message.params ?? {}, rest);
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
        const ready = await lineFor(owner, reserved.port, message.id, signal, told);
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
        // One cut off by its browser ending is no browsing: whoever has the window next would be recorded as this turn.
        tellBrowsed(deps.castd, !closed && answer.error === undefined, owner, manifest.conversationId);
        const steered = withSignedInDoor(route.coveredHosts(owner), message.params, withNote(route.standIn.noted(answer), note));
        return { ...maskLocked(owner, network === undefined ? steered : redactNetworkAnswer(network, steered)), id: message.id ?? null };
    };

    const handle = async (message: RpcMessage, signal?: AbortSignal): Promise<RpcMessage | undefined> => {
        switch (message.method) {
            case "initialize": {
                clientInitialize = message.params;
                const version = message.params?.["protocolVersion"];
                return {
                    jsonrpc: "2.0",
                    id: message.id ?? null,
                    result: {
                        protocolVersion: isString(version) ? version : PROTOCOL_VERSION,
                        capabilities: { tools: {} },
                        serverInfo: { name: "intentic-browser", version: "1.0.0" },
                    },
                };
            }
            case "ping":
                return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
            // Answered from the schema cache: the tool list is what a client needs before it can call anything, and
            // paying a browser to learn it is the cost the router exists to avoid.
            case "tools/list":
                try {
                    const { list: probed } = await schemas();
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
            case "tools/call": {
                const told: string[] = [];
                return withNote(await call(message, signal, told), told[0]);
            }
            // A call whose backend is still being prepared has sent nothing to cancel; it lands when the backend does.
            case "notifications/cancelled": {
                const requestId = message.params?.["requestId"];
                const route = isString(requestId) || typeofNumber(requestId) ? inflight.get(requestId) : undefined;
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
                // Killed if it has not gone in time: one that hangs on its way out would keep running for as long as its
                // conversation goes on, since the reaper leaves a working conversation's processes.
                void endProcess(backend.child);
            }
            backends.clear();
        },
        live: () => [...backends.keys()],
    };
};

// Makes one turn's router: the turn's lease owns it from there, and closes it when the turn ends.
export type BrowserRouterFactory = (manifest: RouterManifest) => BrowserRouter;
