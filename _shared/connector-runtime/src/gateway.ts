import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { connectExtensionProcess } from "@intentic/extension-api/runtime";
// The subpath, not the package root: the root loads every schema in the contract, tens of megabytes a gateway never uses.
import {
    DELIVER_ID_FEATURE,
    ListenerDeliverSchema,
    type ListenerGatewayPhase,
    type ListenerStatus,
} from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { extensionGatewayUrlFile } from "@intentic/sandbox-contract/workspace-state";
import { createDaemonClient } from "./daemon.js";
import { type DeliveryReceipts, deliveryReceipts } from "./durable/delivery-receipts.js";
import { spoolDispatches } from "./durable/dispatch-spool.js";
import { type UnsentReplies, unsentReplies } from "./durable/unsent-replies.js";
import type { GatewayCtx } from "./context.js";
import { createLog, type Logger } from "./log.js";
import { GatewayRefusal, type PostFailure, postFailureOf } from "./post-failure.js";

// The connector gateway shell: a baked extension's autoStart process that reconciles a connector's desired connections
// against the daemon's listener state when something moves (gatewayCadence below), reports status, serves /health and the
// connector's control routes, and lets go of all of it when told to stop. The daemon holds no provider connection; the
// gateway does. (2026-12-31) It runs as a process of its own, or beside other gateways on a thread of the extension host
// (`connectorGateway`): so it reads its environment from what it is handed, and ends nothing but itself.

// How long a fatal connect (revoked token, missing intent, webhook conflict) pauses reconnecting.
const FATAL_RETRY_MS = 300_000;
// The status lease: the daemon ages a gateway's status out after 90 s (listener-status.ts), three missed posts.
const STATUS_MS = 30_000;
// How long a close may hold up shutdown before it proceeds anyway: inside the 2.5 s the extension host gives a stop.
const SHUTDOWN_TIMEOUT_MS = 2_000;

// WHAT MOVES A GATEWAY, AND THE ONE TIMER IT KEEPS (2026-12-07). The daemon pokes /reconcile when an automation or a
// capability changes, a connector says `changed` when a connection it holds moved (it ended, a pairing code came), and a
// fatal connect's backoff ends on a timer of its own: each reconciles and then posts status at once. The status post is
// also the gateway's lease, since the daemon ages a status out after 90 s so a gateway that died reads as gone, so it
// repeats every `leaseMs`; a lease tick that finds the gateway unsettled (the last state read failed, a held connection
// is dead, a wanted one is not open) reconciles first, which is how a connector that never says `changed` still gets
// its slot back. Until then every gateway also read the daemon's listener state every 30 s whether anything moved.

export interface CadenceDeps {
    readonly reconcile: () => Promise<void>;
    readonly post: () => Promise<void>;
    // Whether a reconcile could change anything without the daemon saying so: read on each lease tick.
    readonly unsettled: () => boolean;
    readonly leaseMs: number;
}

export interface Cadence {
    // Reconciles, then posts what the connections are now; for a poke, a connector's `changed`, and the first boot.
    readonly settle: () => Promise<void>;
    // Settles once `ms` from now: the end of a fatal connect's backoff.
    readonly settleIn: (ms: number) => void;
    // Begins the lease; answers what stops it and any backoff still waiting.
    readonly start: () => () => void;
}

export const gatewayCadence = ({ reconcile, post, unsettled, leaseMs }: CadenceDeps): Cadence => {
    const settle = async (): Promise<void> => {
        await reconcile();
        await post();
    };
    const waiting = new Set<ReturnType<typeof setTimeout>>();
    return {
        settle,
        settleIn: (ms) => {
            const timer = setTimeout(() => {
                waiting.delete(timer);
                void settle();
            }, ms);
            timer.unref?.();
            waiting.add(timer);
        },
        start: () => {
            // allow(product-polling): the status post is the gateway's lease (the daemon ages it out after 90 s, so a dead
            // gateway reads as gone); every change already posts at once, and a tick reconciles only an unsettled gateway.
            const lease = setInterval(() => void (unsettled() ? settle() : post()), leaseMs);
            return () => {
                clearInterval(lease);
                for (const timer of waiting) {
                    clearTimeout(timer);
                }
                waiting.clear();
            };
        },
    };
};

export interface ConnectorEntry<TConfig> {
    readonly id: string;
    readonly config: TConfig;
}

// What the shell knows about one slot when a connector computes its status phase or drop decision.
export interface SlotView<THandle> {
    // Whether the gateway should be holding connections: an enabled automation, or the connector opted in.
    readonly holding: boolean;
    // Whether any connection is desired right now (whatsapp: none until a connector has a phone).
    readonly anyDesired: boolean;
    readonly handle: THandle | undefined;
    // Whether the held connection hears its service now; false without one.
    readonly hearing: boolean;
    readonly connecting: boolean;
}

export type CloseReason = "superseded" | "dead" | "shutdown";

export const deliveryErrorResponse = (provider: string, error: unknown): string =>
    error instanceof GatewayRefusal ? error.response : `the ${provider} connector could not deliver that message`;

// What a delivery may say about the message it posted; /deliver answers it as JSON. `url` is a link to the first
// message, for a caller that shows the owner where it went (the approvals queue's posted row).
export interface Delivered {
    readonly url?: string;
}

// The per-provider half of a gateway, returned by the spec's create(ctx), closing over the listener and connection pool
// it builds.
export interface GatewayHooks<TConfig, THandle> {
    // slot id → config for connections that should exist (filtered complete); discord keys by bot token to dedupe.
    readonly desired: (connectors: ReadonlyArray<ConnectorEntry<TConfig>>) => ReadonlyArray<readonly [string, TConfig]>;
    // The connection's identity: a config edit that changes it forces a reconnect; also the fatal-backoff key.
    readonly keyOf: (config: TConfig) => string;
    readonly open: (slotId: string, config: TConfig) => Promise<THandle>;
    readonly close: (slotId: string, handle: THandle, reason: CloseReason) => void | Promise<void>;
    // Whether a held connection is still good; false lets a dead slot be reopened instead of trusted forever.
    readonly alive?: (slotId: string, handle: THandle) => boolean;
    // Whether a held connection hears its service now; one that is finding its way back by itself says false and shows as
    // connecting. The connector calls `changed` at each turn. Absent: a held connection counts as heard.
    readonly hearing?: (slotId: string, handle: THandle) => boolean;
    // Maps an unfixable failure to the sentence the owner sees; undefined means transient, retry with no backoff.
    readonly fatal?: (error: unknown) => string | undefined;
    // The slot a connector capability's status row reads (default: its own id; discord: its bot token).
    readonly slotIdOf?: (connector: ConnectorEntry<TConfig>) => string;
    // Overrides the derived phase (discord probes its client pool; whatsapp stays "connecting" while pairing).
    readonly phase?: (connector: ConnectorEntry<TConfig>, view: SlotView<THandle>) => ListenerGatewayPhase;
    // Per-gateway extras riding the status snapshot (discord: the live voice session; whatsapp: pairing codes).
    readonly statusExtras?: () => Omit<ListenerStatus, "connections">;
    // Delivers a message into a channel between turns; channelId is the provider's own listener-reported id, and
    // `thread` the thread inside it the conversation lives in, when it lives in one.
    readonly deliver?: (channelId: string, text: string, thread?: string) => Promise<Delivered | void>;
    // The connector's loopback control surface; undefined means unmatched, throwing sends a 500 with the message.
    readonly routes?: (req: IncomingMessage, body: () => Promise<string>) => Promise<{ status?: number; body: string } | undefined>;
    // Overrides the default shutdown (close every held connection); use for a connector with its own teardown.
    readonly shutdown?: (wired: ReadonlyMap<string, THandle>) => void | Promise<void>;
}

// Shell-owned levers a connector's callbacks pull mid-life: a poll loop that dies after a successful open can
// still report the same fatal backoff an open failure would.
export interface GatewayControl {
    readonly markFatal: (key: string, detail: string) => void;
    // Something a held connection's status reads moved (its phase, a pairing code), or the connection ended: reconciles,
    // reopening a dead slot, and posts status at once rather than on the next lease.
    readonly changed: () => void;
}

export interface GatewaySpec<TConfig extends { readonly provider: string }, THandle> {
    readonly provider: string;
    // Hold connections while a connector exists, automations or not (whatsapp: pairing starts on capability add).
    readonly connectWithoutAutomations?: boolean;
    // Status lease override; a change posts at once whatever this says.
    readonly statusMs?: number;
    // Writes the provider's extensionGatewayUrlFile so the agent's CLI can find the control surface (readGatewayUrl).
    readonly publishGatewayUrl?: boolean;
    readonly create: (ctx: GatewayCtx<TConfig>, control: GatewayControl) => GatewayHooks<TConfig, THandle>;
}

const readBody = async (req: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
};

// Phase without a `phase` hook: idle if not holding, ready if a held handle hears its service, connecting if it does not
// or if an open is in flight.
export const defaultPhase = <THandle>(view: SlotView<THandle>): ListenerGatewayPhase => {
    if (!view.holding) {
        return "idle";
    }
    if (view.handle !== undefined) {
        return view.hearing ? "ready" : "connecting";
    }
    return view.connecting ? "connecting" : "disconnected";
};

// The status a failed deliver answers, which the daemon's outbox decides by (its listener-deliver.ts): a message that never
// went is tried for its whole day, one that may have arrived is not tried again, any other failure a few times. A daemon
// older than the first two reads each as the last.
const DELIVER_FAILED = { unsent: 503, unconfirmed: 504, failed: 502, refused: 502 } as const satisfies Record<PostFailure, number>;

export interface DeliverDeps {
    readonly receipts: DeliveryReceipts;
    readonly unsent: UnsentReplies;
    readonly log: Logger;
}

// The /deliver door: what it answers for a request body. A failed deliver answers the provider's bare sentence, not the
// generic `error:`-prefixed line; a delivered one answers what the hook said about it, as JSON. A body naming its
// reply's id posts that id once (delivery-receipts.ts).
export const deliverAnswer = async (
    provider: string,
    deliver: GatewayHooks<never, never>["deliver"],
    { receipts, unsent, log }: DeliverDeps,
    raw: string,
): Promise<{ status: number; body: string; type: string }> => {
    const plain = (status: number, body: string) => ({ status, body, type: "text/plain" });
    if (deliver === undefined) {
        return plain(501, `the ${provider} connector cannot post into a channel on its own`);
    }
    // Not JSON at all, or missing what it needs.
    const body = parseJsonWith(raw, ListenerDeliverSchema);
    if (body === undefined) {
        return plain(400, "channelId and text required");
    }
    const { channelId, text, thread, id } = body;
    try {
        const delivered: Delivered | void = await receipts.once(id, () => deliver(channelId, text, thread));
        unsent.delivered(id);
        return { status: 200, body: JSON.stringify(delivered ?? {}), type: "application/json" };
    } catch (error) {
        if (!(error instanceof GatewayRefusal)) {
            log.error({ err: error }, "delivery failed");
        }
        return plain(DELIVER_FAILED[postFailureOf(error) ?? "failed"], deliveryErrorResponse(provider, error));
    }
};

export interface OpenGateway {
    readonly stop: () => Promise<void>;
}

// A gateway's `startProcess` (ExtensionProcessModule), named here so a connector's own build can name it without a
// dependency on the extension api.
export interface StartGateway {
    (context: { readonly env: Readonly<Record<string, string>> }): Promise<OpenGateway>;
}

// Serving once it resolves; the connections themselves come after, since a chat service may take its time.
const openGateway = async <TConfig extends { readonly provider: string }, THandle>(
    spec: GatewaySpec<TConfig, THandle>,
    env: NodeJS.ProcessEnv,
    log: Logger,
): Promise<OpenGateway> => {
    // The process's own extension api, from the environment the daemon started it with (its token, its directories):
    // the same api a `server` bundle is handed, so a gateway reaches the daemon the way a backend does.
    const runtime = connectExtensionProcess(env, { log: (message) => log.info({}, message) });
    const port = Number(env["PORT"] ?? "");
    if (port === 0) {
        throw new Error("missing PORT, which the sandbox daemon sets");
    }
    const workspaceRoot = runtime.api.workspaceRoot;

    // Every message heard goes through the spool: kept on disk until the daemon admits it (dispatch-spool.ts).
    const daemon = spoolDispatches(createDaemonClient<TConfig>(spec.provider, runtime.api.daemon, log), { dir: join(runtime.api.stateDir, "dispatch-spool"), log });
    // What /deliver posted by reply id, so the daemon's retry of a reply posts it once (delivery-receipts.ts).
    const receipts = deliveryReceipts(join(runtime.api.stateDir, "delivery-receipts.json"), log);
    const unsent = unsentReplies(daemon);

    // Told to stop: nothing is opened, reconciled or posted from then on. An answer already streaming into a chat ends
    // by itself.
    let stopped = false;
    // Which connection each slot holds, and the config key it was built from (to detect a token edit as a change).
    const wired = new Map<string, { key: string; handle: THandle }>();
    const connecting = new Set<string>();
    const fatalUntil = new Map<string, number>();

    const markFatal = (key: string, detail: string): void => {
        fatalUntil.set(key, Date.now() + FATAL_RETRY_MS);
        cadence.settleIn(FATAL_RETRY_MS);
        void daemon.failure(detail);
    };
    const hooks = spec.create({ api: runtime.api, daemon, unsent, workspaceRoot, log }, { markFatal, changed: () => void cadence.settle() });
    let connectors: ReadonlyArray<ConnectorEntry<TConfig>> = [];
    let holding = false;
    let anyDesired = false;
    // What the last reconcile wanted held, and whether the daemon's state could not be read: what a lease tick checks.
    let desired = new Map<string, TConfig>();
    let unread = true;

    const alive = hooks.alive ?? ((): boolean => true);
    const backingOff = (config: TConfig): boolean => Date.now() < (fatalUntil.get(hooks.keyOf(config)) ?? 0);
    const unsettled = (): boolean =>
        unread ||
        [...wired].some(([slotId, slot]) => !alive(slotId, slot.handle)) ||
        [...desired].some(([slotId, config]) => !wired.has(slotId) && !connecting.has(slotId) && !backingOff(config));

    const reconcile = async (): Promise<void> => {
        if (stopped) {
            return;
        }
        const state = await daemon.state().catch((error: unknown) => {
            log.error({ err: error }, "listener state fetch failed");
            return undefined;
        });
        unread = state === undefined;
        if (state === undefined) {
            return;
        }
        connectors = state.connectors;
        // hooks.desired runs every tick even while not holding; the shell alone decides whether to keep the result.
        holding = spec.connectWithoutAutomations === true || state.automations.length > 0;
        const wanted = hooks.desired(connectors);
        desired = new Map(holding ? wanted : []);
        anyDesired = desired.size > 0;
        // Deleting the current key during a Map iteration is safe (the iterator skips removed entries).
        for (const [slotId, slot] of wired) {
            const config = desired.get(slotId);
            const reason: CloseReason | undefined =
                config === undefined || hooks.keyOf(config) !== slot.key ? "superseded" : alive(slotId, slot.handle) ? undefined : "dead";
            if (reason !== undefined) {
                wired.delete(slotId);
                await hooks.close(slotId, slot.handle, reason);
            }
        }
        for (const [slotId, config] of desired) {
            const key = hooks.keyOf(config);
            if (wired.has(slotId) || connecting.has(slotId) || backingOff(config)) {
                continue;
            }
            connecting.add(slotId);
            try {
                const handle = await hooks.open(slotId, config);
                if (stopped) {
                    await hooks.close(slotId, handle, "shutdown");
                    return;
                }
                fatalUntil.delete(key);
                wired.set(slotId, { key, handle });
            } catch (error) {
                log.error({ err: error, slotId }, "connect failed");
                const detail = hooks.fatal?.(error);
                if (detail !== undefined) {
                    markFatal(key, detail);
                }
            } finally {
                connecting.delete(slotId);
            }
        }
    };

    // Reconciles never overlap or reject; a poke mid-tick waits for the tick instead of racing a duplicate connect.
    let reconciling: Promise<void> = Promise.resolve();
    const reconcileNow = (): Promise<void> => {
        reconciling = reconciling.then(async () => {
            try {
                await reconcile();
            } catch (error) {
                log.error({ err: error }, "reconcile failed");
            }
        });
        return reconciling;
    };

    const postStatus = async (): Promise<void> => {
        if (stopped) {
            return;
        }
        const connections = connectors.map((connector) => {
            const slotId = (hooks.slotIdOf ?? ((entry: ConnectorEntry<TConfig>): string => entry.id))(connector);
            const slot = wired.get(slotId);
            // A held-but-dead connection reads as absent, so the phase reports disconnected, not a doomed slot.
            const handle = slot !== undefined && alive(slotId, slot.handle) ? slot.handle : undefined;
            const view: SlotView<THandle> = {
                holding,
                anyDesired,
                handle,
                hearing: handle !== undefined && (hooks.hearing?.(slotId, handle) ?? true),
                connecting: connecting.has(slotId),
            };
            return {
                capabilityId: connector.id,
                provider: spec.provider,
                gateway: (hooks.phase ?? ((_: ConnectorEntry<TConfig>, each: SlotView<THandle>) => defaultPhase(each)))(connector, view),
            };
        });
        // The features say what this build does that an older one did not, for a daemon newer than this gateway.
        await daemon.status({ connections, ...hooks.statusExtras?.(), features: [DELIVER_ID_FEATURE] });
    };
    // The posts on their way: a stop waits for them, so none reaches the daemon after the next gateway's first.
    const posting = new Set<Promise<void>>();
    const post = async (): Promise<void> => {
        const sent = postStatus();
        posting.add(sent);
        try {
            await sent;
        } finally {
            posting.delete(sent);
        }
    };
    const cadence = gatewayCadence({
        reconcile: reconcileNow,
        post,
        unsettled,
        leaseMs: spec.statusMs ?? STATUS_MS,
    });

    // Loopback surface: /health always, plus the connector's control routes when it has a CLI; binds PORT.
    const server: Server = createServer((req, res) => {
        const send = (text: string, status = 200, type = "text/plain"): void => {
            res.writeHead(status, { "content-type": `${type}; charset=utf-8` });
            res.end(text);
        };
        void (async () => {
            try {
                const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
                if (req.method === "GET" && path === "/health") {
                    return send("ok");
                }
                // Daemon pokes this when an automation or capability changes; awaited, so it returns only once
                // connections match.
                if (req.method === "POST" && path === "/reconcile") {
                    await cadence.settle();
                    return send("ok");
                }
                if (req.method === "POST" && path === "/deliver") {
                    const answer = await deliverAnswer(spec.provider, hooks.deliver, { receipts, unsent, log }, await readBody(req));
                    return send(answer.body, answer.status, answer.type);
                }
                const handled = await hooks.routes?.(req, () => readBody(req));
                if (handled !== undefined) {
                    return send(handled.body, handled.status ?? 200);
                }
                return send("not found", 404);
            } catch (error) {
                log.error({ err: error }, "control request failed");
                return send("internal gateway error", 500);
            }
        })();
    });

    // Publishes the control address for the agent's CLI to read.
    if (spec.publishGatewayUrl === true) {
        const urlFile = join(workspaceRoot, extensionGatewayUrlFile(spec.provider));
        await mkdir(dirname(urlFile), { recursive: true });
        await writeFile(urlFile, `http://127.0.0.1:${port}`);
    }
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    }).catch((error: unknown) => {
        runtime.close();
        throw error;
    });
    log.info({ port }, `${spec.provider} gateway listening`);

    let endLease = (): void => undefined;
    const began = (async () => {
        await cadence.settle();
        if (!stopped) {
            // What an earlier process heard and the daemon never took goes to it now, oldest first.
            void daemon.replay();
            endLease = cadence.start();
        }
    })();
    began.catch((error: unknown) => log.error({ err: error }, "the gateway's first round failed"));

    return {
        stop: async () => {
            stopped = true;
            endLease();
            daemon.close();
            server.close();
            const wind = async (): Promise<void> => {
                const held = [...wired];
                wired.clear();
                if (hooks.shutdown !== undefined) {
                    await hooks.shutdown(new Map(held.map(([slotId, slot]) => [slotId, slot.handle])));
                } else {
                    await Promise.allSettled(held.map(async ([slotId, slot]) => hooks.close(slotId, slot.handle, "shutdown")));
                }
            };
            await within(async () => void (await Promise.all([wind(), Promise.allSettled(posting)])), SHUTDOWN_TIMEOUT_MS, undefined);
            runtime.close();
            server.closeAllConnections();
        },
    };
};

/** The gateway as a process of its own: runs until it is told to end, and exits non-zero when it cannot start. */
export const runConnectorGateway = async <TConfig extends { readonly provider: string }, THandle>(spec: GatewaySpec<TConfig, THandle>): Promise<void> => {
    const log = createLog(spec.provider);
    let gateway: OpenGateway;
    try {
        gateway = await openGateway(spec, process.env, log);
    } catch (error) {
        log.error({ err: error }, `the gateway can't start: ${errorMessage(error)}`);
        process.exit(1);
    }
    // Once serving, one process holds every slot's connection: a stray rejection in one connector callback is logged,
    // not fatal to all. Installed only now, so a gateway that cannot start still exits non-zero for its supervisor.
    process.on("unhandledRejection", (reason) => {
        log.error({ err: reason }, "unhandled rejection in the gateway");
    });
    const shutdown = (): void => {
        void gateway.stop().finally(() => process.exit(0));
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    // SIGHUP is also handled for a gateway still run under a pty, whose vanishing delivers this signal.
    process.on("SIGHUP", shutdown);
};

/**
 * What a gateway's module exports as `startProcess`, for the extension host to run it beside other gateways
 * (`contributes.processes[].module`). Run as a program (`command`), the module starts itself as a process instead.
 */
export const connectorGateway = <TConfig extends { readonly provider: string }, THandle>(
    meta: { readonly main?: boolean },
    spec: GatewaySpec<TConfig, THandle>,
): StartGateway => {
    if (meta.main === true) {
        void runConnectorGateway(spec);
    }
    return ({ env }) => openGateway(spec, env, createLog(spec.provider));
};
