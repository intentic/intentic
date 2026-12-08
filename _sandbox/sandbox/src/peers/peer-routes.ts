import { createHash } from "node:crypto";
import { upgradeWebSocket, type WebSocketLike } from "@hono/node-server";
import { errorMessage } from "@intentic/base/errors";
import { PEER_TRY_AGAIN, PEER_UNAUTHORIZED } from "@intentic/sandbox-contract/peer-dial";
import { converterReadable, MCP_PROTOCOL_VERSION } from "@intentic/sandbox-contract/peer-mcp-server";
import { type PeerEnrollmentRequest, PeerEnrollmentRequestSchema } from "@intentic/sandbox-contract/schemas/hosts";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { Context } from "hono";
import type { z } from "zod";
import type { MountCall } from "../agent/tools/turn-mounts.routes.js";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import { ownerDenied, unavailableIfUnreadable } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { AppEnv } from "../app-env.js";
import type { RawRouteTable } from "../http/raw-route-server.js";
import { createRepeatGate } from "../logs/repeat-gate.js";
import { opt } from "../opt.js";
import { type CallDeadline, callFailure, listedReadOnly } from "./call-failure.js";
import type { PeerDoor, PeerKind, PeerSlug } from "./peer.js";
import type { PeerClient, PeerHub } from "./peer-hub.js";
import type { PeerStore } from "./peer-store.js";

// Every peer door's routes:
// - /system/<slug>/connect: WebSocket, authenticated by the first frame, never the URL
// - /system/<slug>/enroll: redeems the one-time pairing for the durable token
// - /system/<slug>/pair: a maintainer or the owner mints a single-use pairing for one id
// - /system/<slug>: roster; DELETE /system/<slug>/:id drops enrollment and the live socket
// For an MCP-reachable door, `mcp` is the endpoint the daemon's one MCP door (agent/tools/turn-mounts.routes.ts) hands
// a message to once the turn's lease holds this peer: never the peer's own enrollment token, and the conversation comes
// from the lease. It forwards JSON-RPC unparsed, with only a pre-call judgement and a post-call seal as interpretation.

// How long a fresh socket may stay anonymous before the daemon closes it; its only job then is send hello.
const AUTH_DEADLINE_MS = 10_000;

// Standard WebSocket "protocol error". Here it means one thing: a first frame this build cannot read as a hello.
const PROTOCOL_ERROR = 1002;

// Standard WebSocket "going away", as the hub's heartbeat closes with: a peer that stopped answering, redialled as usual.
const PEER_GONE_QUIET = 1001;

// The real `ws` socket under hono's WebSocketLike, which names no way to drop it at once.
const terminable = (socket: WebSocketLike | undefined): socket is WebSocketLike & { terminate: () => void } => socket !== undefined && "terminate" in socket;

// A gate on a tool call before it crosses to the peer: a refusal returns as a tool result the model reads.
// A gate answers with a refusal the model reads, the message to send instead (the same call with what only the daemon may
// add to it, as the hosts gate adds an administrator run's signed grant), or undefined to send it as it came.
export type PeerCallGate = (
    payload: unknown,
    call: { readonly id: string; readonly conversationId: string | undefined },
) => Promise<{ readonly refusal: string } | { readonly forward: RpcMessage } | undefined>;

// What the door's gate makes of a message: the refusal to answer with, or the message to send (its own, or the one the
// gate rewrote).
const throughGate = async (
    gate: PeerCallGate | undefined,
    message: RpcMessage,
    call: { readonly id: string; readonly conversationId: string | undefined },
): Promise<{ readonly refusal: string } | { readonly message: RpcMessage }> => {
    const gated = gate === undefined ? undefined : await gate(message, call);
    if (gated === undefined) {
        return { message };
    }
    return "refusal" in gated ? gated : { message: gated.forward };
};

// Where a call goes instead of the id its turn mounted, and the message as that connection reads it; or a refusal the
// model reads, naming where it could go. Answered before the gate, so a call is judged against where it actually runs
// and nobody is asked about one that cannot run at all.
export type PeerCallRoute = { readonly id: string; readonly message: RpcMessage } | { readonly refusal: string };

// A refusal said as a tool result rather than a transport error, so the model reads it and does not retry into it.
const refusedCall = (message: RpcMessage, refusal: string): RpcMessage | undefined =>
    message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: refusal }], isError: true } };

// The connection a message goes to and the message as it goes: the mounted id, unless the door routes it elsewhere.
const destinationOf = async (
    route: ((id: string, message: RpcMessage, call: PeerCallOrigin) => Promise<PeerCallRoute | undefined>) | undefined,
    id: string,
    message: RpcMessage,
    call: PeerCallOrigin,
): Promise<PeerCallRoute> => (route === undefined ? undefined : await route(id, message, call)) ?? { id, message };

// Who a call to a peer comes from: the conversation whose turn mounted it, when one did.
export interface PeerCallOrigin {
    readonly conversationId: string | undefined;
}

export interface PeerRouteDeps<Client extends PeerClient<Facts, Scopes>, Announced, Facts, Scopes, Extra> {
    readonly store: PeerStore<Extra>;
    readonly hub: PeerHub<Client, Announced, Facts, Scopes>;
    // Every enrolled peer plus what the hub knows now; must distinguish never-connected from connected-but-away.
    readonly summaries: () => Promise<readonly unknown[]>;
    // Refusal returns as a tool result, not an error, so the model reads it; the peer's own scopes stay the floor.
    readonly beforeCall?: PeerCallGate;
    // Which connection a message to `id` actually goes to; undefined sends it to `id` as always. Only the hosts door
    // supplies one: a card is one computer whose sides each hold a socket of their own, and a call naming a side that
    // is up should not wait on the side that is down (hosts/host-call-route.ts).
    readonly route?: (id: string, message: RpcMessage, call: PeerCallOrigin) => Promise<PeerCallRoute | undefined>;
    // A peer came up and said what it is. Fire-and-forget by contract: the hosts door uses it to put an agent in the
    // rest of that computer, and a connect must not wait on a download.
    readonly onConnected?: (id: string, facts: Facts) => void;
    // What a `tools/call` answer becomes on its way back to the model, by tool name.
    readonly sealAnswer?: (id: string, tool: string, answer: unknown) => unknown;
    // How long the bridge waits on this one message, where the door knows better than its hub's ceiling (a device call
    // carrying its own timeoutMs), and what the agent reads when that passes; undefined keeps the ceiling.
    readonly deadline?: (message: RpcMessage) => CallDeadline | undefined;
    // The typed client over a socket that just said hello; absent means oRPC's own WebSocket link, which every door
    // but the phone's speaks. The phone's app is not TypeScript, so its door speaks plain JSON-RPC instead
    // (phones/json-rpc-link.ts) behind the same client shape.
    readonly client?: (socket: WebSocket) => Client;
    // How a peer that holds no socket is brought back for a call that needs it: `send` asks it to dial in (a push to a
    // phone) and answers whether anything was sent, then the call waits up to `waitMs` for the socket. Absent for doors
    // whose peer cannot be woken from here, where an offline peer answers at once.
    readonly wake?: { readonly send: (id: string) => Promise<boolean>; readonly waitMs: number };
    // Whether a pairing minted here also gets a short code its install command carries instead of the token
    // (peers/redeem-codes.ts): the device door's, whose install script redeems one. Absent, the answer is the token alone.
    readonly codes?: "device";
    // What a redeeming peer says about itself in its enroll request (PeerEnrollmentRequestSchema), and what follows once
    // its record is written. Only the hosts door has one: its agent says which computer it is on, so the enrollment is
    // written with that machine's id rather than learning it at the first connect (hosts/host-peer.ts). `learn` is never
    // asked about a body the schema refuses, since an older peer sends none, and saying nothing never refuses a redeem.
    // `enrolled` runs before the answer, and a throw from it is logged: the pairing is spent by then, so the token is
    // answered regardless.
    readonly enrollment?: {
        readonly learn: (said: PeerEnrollmentRequest, pairing: { readonly id: string } & Extra) => Partial<Extra>;
        readonly enrolled: (enrollment: { readonly id: string } & Extra) => Promise<void>;
    };
}

// Grant pushed on connect: the capability's own config, for kinds whose config is the grant. Narrowed by kind before
// the cast, tying the shape to Scopes.
const scopesOf = async <Scopes>(services: Services, kind: PeerKind, id: string): Promise<Scopes | undefined> => {
    const capability = (await services.capabilities.list()).find((entry) => entry.id === id && entry.kind === kind);
    return capability === undefined ? undefined : (capability.config as Scopes);
};

// Admitted, or refused with whether the peer should come back. `retry: false` is the expensive answer — it closes the
// socket 1008, which ends the far end's dial loop for good and costs someone a walk to that machine — so it is
// reserved for the one refusal that is genuinely about the credential.
// A refusal names the enrollment and card when the token resolved to one, so its log line says which machine it was.
export type PeerAdmission<Scopes> =
    | { readonly id: string; readonly scopes: Scopes | undefined }
    | { readonly refusal: string; readonly retry: boolean; readonly id?: string; readonly card?: string };

// Who is at the socket and what still grants them anything: the enrollment says which peer, the card says whether the
// owner is still lending it a machine. Only a store this daemon could READ and that holds no such token is final; a
// card that isn't there is drift, not a decision, and the two are on different sides of the line because the manifest
// is a workspace file (.intentic/config/capabilities.json) while the enrollment is not. Drift is caught by
// peers/invariant.ts and healed by dropping the enrollment, which is what turns it into an honest 1008.
export const admitPeer = async <Scopes>(
    services: Services,
    door: Pick<PeerDoor<{ token: string }, unknown, Record<never, never>>, "noun" | "scopesKind">,
    store: Pick<PeerStore<unknown>, "verify">,
    token: string,
): Promise<PeerAdmission<Scopes>> => {
    const presented = await store.verify(token);
    if (presented.kind === "unreadable") {
        return { refusal: `this sandbox cannot read its enrollment manifest right now (${presented.detail})`, retry: true };
    }
    if (presented.kind === "unknown") {
        return { refusal: "unauthorized", retry: false };
    }
    const { id, card } = presented;
    if (door.scopesKind === undefined) {
        return { id, scopes: undefined };
    }
    // The grant is the CARD's, which a connection may be finer than: every environment of one machine is admitted on
    // the one set of switches its owner ticked for that machine. The record says which card; nothing re-parses the id.
    const scopes = await scopesOf<Scopes>(services, door.scopesKind, card);
    return scopes === undefined ? { refusal: `no capability card grants this ${door.noun} anything right now`, retry: true, id, card } : { id, scopes };
};

// Enough of a token's hash to tell two knockers apart in a log, and nothing a reader could present.
const tokenFingerprint = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 8);

// A refused peer redials every 30 seconds, so one enrollment with no card wrote its door's refusal 1,444 times in five
// days without saying which machine it was. Each peer's refusal is written when it changes, then hourly with the count
// it folded, and once more when that peer is let in.
export const createRefusalLog = (logger: Pick<Services["logger"], "warn" | "info">, slug: string, now?: () => number) => {
    const gate = createRepeatGate(now === undefined ? {} : { now });
    return {
        refused: (admission: { readonly refusal: string; readonly retry: boolean; readonly id?: string; readonly card?: string }, token: string): void => {
            // A token no enrollment holds names no machine; its fingerprint still tells one knocker from another.
            const fingerprint = tokenFingerprint(token);
            const verdict = gate.check(admission.id ?? `token:${fingerprint}`, admission.refusal);
            if (!verdict.log) {
                return;
            }
            const who = admission.id === undefined ? { token: fingerprint } : { id: admission.id, card: admission.card };
            const repeated = verdict.repeated > 0 ? { repeated: verdict.repeated } : {};
            logger.warn({ ...who, reason: admission.refusal, retry: admission.retry, ...repeated }, `${slug}: refused a socket`);
        },
        admitted: (id: string): void => {
            const outage = gate.clear(id);
            if (outage !== undefined) {
                logger.info({ id, after: outage.state, repeated: outage.repeated }, `${slug}: admitted a peer it had been refusing`);
            }
        },
    };
};

// Tells a just-attached peer its grant, then asks what it is. Never rejects: nothing awaits a socket handler's promise,
// and a peer whose socket closes between hello and greeting is ordinary.
export const greetPeer = async <Client extends PeerClient<Facts, Scopes>, Facts, Scopes>(
    services: Pick<Services, "logger">,
    slug: string,
    hub: Pick<PeerHub<Client, unknown, Facts, Scopes>, "pushScopes" | "observe">,
    peer: {
        readonly id: string;
        readonly client: Client;
        readonly scopes: Scopes | undefined;
        readonly hangUp: () => void;
        readonly onConnected: ((id: string, facts: Facts) => void) | undefined;
    },
): Promise<void> => {
    let facts: Facts;
    try {
        // Scopes pushed before facts, so a reconnect after the owner tightens a grant enforces it from the first call;
        // one the hub could not deliver has already cost this socket its place.
        if (peer.scopes !== undefined && !(await hub.pushScopes(peer.id, peer.scopes))) {
            return;
        }
        facts = await peer.client.describe();
    } catch (err) {
        services.logger.warn({ err, id: peer.id }, `${slug}: could not greet a peer that just connected, dropping the connection`);
        peer.hangUp();
        return;
    }
    hub.observe(peer.id, facts);
    peer.onConnected?.(peer.id, facts);
};

// Handshake and tools/list are answered here when the peer is offline, so a sleeping device doesn't drop out of the
// turn entirely; everything else still reaches the peer, arriving there as an "asleep" error.
const answeredLocally = (
    hub: Pick<PeerHub<never, unknown, unknown, unknown>, "state" | "knownTools">,
    serverName: string,
    id: string,
    request: RpcMessage,
): RpcMessage | undefined => {
    if (request.method === "initialize") {
        // Last announced build, or "offline" if never seen; must not claim knowledge it doesn't have.
        const version = (hub.state(id).announced as { version?: string } | undefined)?.version;
        return {
            jsonrpc: "2.0",
            id: request.id ?? null,
            result: {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: { name: serverName, version: version ?? "offline" },
            },
        };
    }
    if (request.method === "tools/list") {
        return { jsonrpc: "2.0", id: request.id ?? null, result: hub.knownTools(id) ?? { tools: [] } };
    }
    return undefined;
};

// Forwards the request; remembers a tools/list answer (what makes offline answers possible) and seals a tools/call
// answer. Errors return as JSON-RPC, not HTTP, so the model reads "asleep" instead of a retry loop.
const forwarded = async (
    hub: Pick<PeerHub<never, unknown, unknown, unknown>, "mcp" | "rememberTools">,
    sealAnswer: ((id: string, tool: string, answer: unknown) => unknown) | undefined,
    id: string,
    request: RpcMessage,
    // The failure as the agent reads it (call-failure.ts): the transport's own words say nothing about the command.
    failed: (error: Error, tool: string | undefined) => string,
    deadlineMs?: number,
): Promise<RpcMessage> => {
    const tool = typeof request.params?.["name"] === "string" ? request.params["name"] : undefined;
    try {
        const answer = (await (deadlineMs === undefined ? hub.mcp(id, request) : hub.mcp(id, request, { signal: AbortSignal.timeout(deadlineMs) }))) as RpcMessage;
        if (request.method === "tools/list") {
            // The peer is software on someone else's machine, at whatever build they last installed; what it publishes
            // still has to convert for a local model, where one unconvertible schema fails the whole turn's tool set.
            const listed = (answer as { result?: unknown }).result;
            const result = converterReadable(listed);
            hub.rememberTools(id, result);
            return listed === undefined ? answer : { ...answer, result };
        }
        if (request.method === "tools/call" && sealAnswer !== undefined) {
            return sealAnswer(id, tool ?? "", answer) as RpcMessage;
        }
        return answer;
    } catch (error) {
        return { jsonrpc: "2.0", id: request.id ?? null, error: { code: -32000, message: failed(error instanceof Error ? error : new Error(errorMessage(error)), tool) } };
    }
};

// One forward, waited on for the door's deadline for this message when it names one (a device call's own timeoutMs plus
// the device's answer), else the hub's ceiling; a failure in transit is said as what it means for the call.
const forwardCall = async (
    services: Pick<Services, "logger">,
    door: Pick<PeerDoor<{ token: string }, unknown, Record<never, never>>, "noun" | "slug" | "hub">,
    deps: Pick<PeerRouteDeps<never, unknown, unknown, unknown, unknown>, "sealAnswer" | "deadline"> & {
        readonly hub: Pick<PeerHub<never, unknown, unknown, unknown>, "mcp" | "rememberTools" | "knownTools">;
    },
    id: string,
    message: RpcMessage,
): Promise<RpcMessage> => {
    const deadline = deps.deadline?.(message);
    const failed = (error: Error, tool: string | undefined): string => {
        // Whether the tool only reads, as the peer that answers this call listed it (a distro's own list, when routed there).
        const readOnly = listedReadOnly(deps.hub, id, tool);
        const failure = callFailure(door.noun, id, tool, error, deadline?.ms ?? door.hub.callTimeoutMs, { passed: deadline?.passed, readOnly });
        // The raw words stay in the log, where a transport bug is still diagnosable; the agent reads the sentence.
        if (failure.kind !== "other") {
            services.logger.info({ id, tool, kind: failure.kind, reason: errorMessage(error) }, `${door.slug}: a forwarded call failed in transit (${failure.kind})`);
        }
        return failure.text;
    };
    return await forwarded(deps.hub, deps.sealAnswer, id, message, failed, deadline?.ms);
};

// What a redeeming peer said about itself, when its door asks and the body reads as a request; otherwise nothing.
const saidOnEnroll = async (c: Context<AppEnv>, asked: boolean): Promise<PeerEnrollmentRequest | undefined> => {
    if (!asked) {
        return undefined;
    }
    // allow(silent-catch): no body, or one that is not JSON, is a peer older than the request that said nothing
    return PeerEnrollmentRequestSchema.safeParse(await c.req.json().catch(() => undefined)).data;
};

// POST /system/<slug>/enroll's work: the pairing redeemed into a record written with whatever the peer said about itself.
const enrollPeer = async <Extra>(
    c: Context<AppEnv>,
    services: Pick<Services, "logger">,
    door: Pick<PeerDoor<{ token: string }, unknown, Record<never, never>>, "slug" | "noun" | "expired">,
    deps: Pick<PeerRouteDeps<never, unknown, unknown, unknown, Extra>, "store" | "enrollment">,
): Promise<Response> => {
    const { store, enrollment } = deps;
    const said = await saidOnEnroll(c, enrollment !== undefined);
    const enrolled = await store.enroll(
        c.req.header("x-intentic-pair") ?? "",
        enrollment === undefined || said === undefined ? undefined : (pairing) => enrollment.learn(said, pairing),
    );
    if (enrolled === undefined) {
        return c.json({ error: door.expired }, 401);
    }
    await enrollment?.enrolled(enrolled).catch((err: Error) => {
        services.logger.warn({ err, id: enrolled.id }, `${door.slug}: enrolled a ${door.noun}, but what follows its enrollment failed`);
    });
    return c.json(enrolled);
};

export const createPeerRoutes = <
    Hello extends { readonly token: string },
    Client extends PeerClient<Facts, Scopes>,
    Announced,
    Facts,
    Scopes,
    Shape extends z.ZodRawShape,
>(
    services: Services,
    door: PeerDoor<Hello, Announced, Shape>,
    deps: PeerRouteDeps<Client, Announced, Facts, Scopes, z.infer<z.ZodObject<Shape>>>,
) => {
    const { store, hub } = deps;
    const refusals = createRefusalLog(services.logger, door.slug);

    // Peer's socket, exempt from the bearer middleware like other upgrades; authorized by the enrollment token in the
    // hello frame, which resolves which peer this is. The daemon never trusts a peer's own identity claim.
    const connect = upgradeWebSocket(() => {
        let detach: (() => void) | undefined;
        let deadline: NodeJS.Timeout | undefined;

        return {
            onOpen: (_event, ws) => {
                deadline = setTimeout(() => {
                    if (detach === undefined) {
                        // A hello that did not arrive says nothing about the enrollment behind it: a laptop waking on a
                        // slow link is exactly the peer this must not unpair.
                        ws.close(PEER_TRY_AGAIN, "no hello within the deadline");
                    }
                }, AUTH_DEADLINE_MS);
            },
            // Reads only the hello; once verified, the socket passes to the oRPC link, which rejects a stray second
            // hello.
            onMessage: async (event, ws) => {
                if (detach !== undefined) {
                    return;
                }
                let raw: unknown;
                try {
                    raw = JSON.parse(String(event.data));
                } catch {
                    raw = undefined;
                }
                const hello = door.hello.schema.safeParse(raw);
                if (!hello.success) {
                    services.logger.warn({ err: hello.error }, `${door.slug}: first frame was not a hello`);
                    // A frame this build cannot read is a protocol fault, named as one. Not 1008: the likeliest cause
                    // is a peer older or newer than this daemon, and version skew must cost a reconnect, not a pairing.
                    ws.close(PROTOCOL_ERROR, "first frame was not a hello");
                    return;
                }
                const admitted = await admitPeer<Scopes>(services, door, store, hello.data.token);
                if ("refusal" in admitted) {
                    refusals.refused(admitted, hello.data.token);
                    ws.close(admitted.retry ? PEER_TRY_AGAIN : PEER_UNAUTHORIZED, admitted.refusal);
                    return;
                }
                const { id, scopes } = admitted;
                refusals.admitted(id);
                clearTimeout(deadline);
                // `.raw` is the real `ws` socket with the surface oRPC's link needs; WSContext is only a send/close
                // façade.
                const socket = ws.raw as unknown as WebSocket;
                const hangable = ws.raw;
                const client = deps.client?.(socket) ?? (createORPCClient(new RPCLink({ websocket: socket })) as unknown as Client);
                detach = hub.attach(id, {
                    client,
                    close: (code, reason) => ws.close(code, reason),
                    // The replaced and the unanswering are hung up on, not asked to close: a half-open socket never
                    // answers the close handshake, and every call riding it waits out ws's 30 s (peer-hub.ts).
                    ...opt("terminate", terminable(hangable) ? () => hangable.terminate() : undefined),
                    announced: door.hello.announced(hello.data),
                });
                await greetPeer(services, door.slug, hub, {
                    id,
                    client,
                    scopes,
                    hangUp: () => {
                        ws.close(PEER_GONE_QUIET, "no answer");
                        detach?.();
                    },
                    onConnected: deps.onConnected,
                });
            },
            onClose: () => {
                clearTimeout(deadline);
                detach?.();
            },
            onError: (event) => {
                services.logger.warn({ event: String(event) }, `${door.slug}: socket error`);
            },
        };
    });

    // Agent's way onto a peer: one JSON-RPC message in, the peer's answer out. A door that declares no bridge (a runner's
    // contract is typed end-to-end) answers every message with that, though no turn ever mounts one.
    const mcpSpec = door.mcp;
    const mcp = async (target: { readonly id: string }, asked: RpcMessage, call: MountCall): Promise<RpcMessage | undefined> => {
        if (mcpSpec === undefined) {
            return asked.id === undefined ? undefined : { jsonrpc: "2.0", id: asked.id, error: { code: -32601, message: `a ${door.noun} has no MCP bridge` } };
        }
        // From here on `id` and `message` are where the call actually goes, which is the mounted id unless the door
        // routes it elsewhere; everything after (enrollment, the gate, the forward) is about that connection.
        const destination = await destinationOf(deps.route, target.id, asked, { conversationId: call.conversationId });
        if ("refusal" in destination) {
            return refusedCall(asked, destination.refusal);
        }
        const { id, message: routed } = destination;
        if (!(await store.enrolled(id))) {
            return routed.id === undefined
                ? undefined
                : { jsonrpc: "2.0", id: routed.id, error: { code: -32000, message: `no connected ${door.noun} named "${id}"` } };
        }
        const gated = await throughGate(deps.beforeCall, routed, { id, conversationId: call.conversationId });
        if ("refusal" in gated) {
            return { jsonrpc: "2.0", id: routed.id ?? null, result: { content: [{ type: "text", text: gated.refusal }], isError: true } };
        }
        const { message } = gated;
        if (message.id === undefined) {
            // Forwarded and forgotten: a notification expects no answer; skipped when the peer is offline.
            void hub.mcp(id, message).catch(() => undefined);
            return undefined;
        }
        const local = hub.online(id) ? undefined : answeredLocally(hub, mcpSpec.serverName(id), id, message);
        if (local !== undefined) {
            return local;
        }
        // A tool call to a peer that can be woken: ask it to dial in and give it a moment, rather than answering
        // "asleep" for a phone in a pocket that would have come in seconds. Whatever happens, the call below says.
        if (!hub.online(id) && deps.wake !== undefined && message.method === "tools/call") {
            const sent = await deps.wake.send(id).catch((error: unknown) => {
                services.logger.warn({ err: error, id }, `${door.slug}: could not wake this ${door.noun}`);
                return false;
            });
            if (sent) {
                await hub.whenOnline(id, deps.wake.waitMs);
            }
        }
        return await forwardCall(services, door, deps, id, message);
    };

    return {
        connect,
        mcp,
        // Maintainer and up, the operating gate (`ownerDenied`); a capability door mints only for an existing card, a
        // runner's pairing names what it becomes.
        pair: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await ownerDenied(services, c);
            if (denied !== undefined) {
                return denied;
            }
            const id = c.req.query("id") ?? "";
            if (door.scopesKind !== undefined) {
                // Through the card, as admission is: one environment of a machine is a connection of the machine's own
                // card, so re-pairing a distro is the same grant as re-pairing the PC it runs on.
                if ((await scopesOf(services, door.scopesKind, store.cardFor(id))) === undefined) {
                    return c.json({ error: `no connected-${door.noun} capability with that id` }, 404);
                }
            } else if (id === "") {
                return c.json({ error: `name the ${door.noun}: /system/${door.slug}/pair?id=<name>` }, 400);
            }
            const minted = store.mintPairing(id);
            return c.json(
                deps.codes === undefined
                    ? minted
                    : { ...minted, code: services.redeemCodes.mint({ kind: deps.codes, pairToken: minted.token }, minted.expiresIn) },
            );
        },
        // POST /system/<slug>/enroll: authorized by the pairing alone, exempt from the bearer middleware. A manifest
        // this build cannot read refuses the enrollment with the pairing left unspent (peer-store.ts), answered as the
        // doors' 503 rather than a 500.
        enroll: async (c: Context<AppEnv>): Promise<Response> => unavailableIfUnreadable(c, async () => await enrollPeer(c, services, door, deps)),
        /** GET /system/<slug> */
        list: async (c: Context<AppEnv>): Promise<Response> => c.json({ [door.listKey]: await deps.summaries() }),
        // Drops the enrollment and the live socket; the software itself stays until removed at the keyboard. Maintainer
        // and up, the same gate as minting the pairing.
        revoke: async (c: Context<AppEnv>): Promise<Response> => {
            const denied = await ownerDenied(services, c);
            if (denied !== undefined) {
                return denied;
            }
            const id = c.req.param("id") ?? "";
            hub.disconnect(id, `this ${door.noun}'s access was revoked`);
            return (await store.revoke(id)) ? c.json({ ok: true }) : c.json({ error: `no such ${door.noun}` }, 404);
        },
    };
};

export type PeerRoutes = ReturnType<typeof createPeerRoutes>;

// Every route of one peer door, each under its declaration; one table ensures a door's socket and enroll route share
// the same slug. The MCP bridge is not among them: it is reached through the daemon's one MCP door.
export type PeerRouteKey<S extends PeerSlug> =
    | `POST /system/${S}/pair`
    | `POST /system/${S}/enroll`
    | `GET /system/${S}`
    | `DELETE /system/${S}/{id}`
    | `GET /system/${S}/connect`;

export const peerRouteTable = <S extends PeerSlug>(door: { readonly slug: S }, routes: PeerRoutes): RawRouteTable<PeerRouteKey<S>> =>
    // SAFETY: each key below is spelled from `door.slug`, which is the S the table is typed by.
    ({
        [`POST /system/${door.slug}/pair`]: routes.pair,
        [`POST /system/${door.slug}/enroll`]: routes.enroll,
        [`GET /system/${door.slug}`]: routes.list,
        [`DELETE /system/${door.slug}/{id}`]: routes.revoke,
        [`GET /system/${door.slug}/connect`]: routes.connect,
    }) as RawRouteTable<PeerRouteKey<S>>;
