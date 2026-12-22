import { converterReadable } from "@intentic/sandbox-contract/peer-mcp-server";
import type { Logger } from "pino";
import { createRepeatGate } from "../logs/repeat-gate.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import type { PeerHubSpec } from "./peer.js";
import { memoryPeerTools, type PeerToolMemory } from "./peer-tool-memory.js";

// Live half of a peer door: who holds a socket, and the typed client for each; correlating request/response is the
// link's job. Liveness is in-memory only: online is a socket fact that doesn't survive a restart, and persisting it
// would let the UI claim a reach the daemon doesn't have. What a peer PUBLISHES is the opposite case and does persist
// (peer-tool-memory.ts): a turn must be able to list an asleep browser's tools and be told it is asleep, rather than
// not see it at all.

// What every peer's contract answers; method-typed so an oRPC client satisfies it structurally. Optional where only
// some doors have the procedure (a runner has no MCP pipe or grant).
export interface PeerClient<Facts, Scopes> {
    describe(input?: undefined, options?: { readonly signal?: AbortSignal }): Promise<Facts>;
    ping(input?: undefined, options?: { readonly signal?: AbortSignal }): Promise<unknown>;
    mcp?(payload: unknown, options?: { readonly signal?: AbortSignal }): Promise<unknown>;
    setScopes?(scopes: Scopes, options?: { readonly signal?: AbortSignal }): Promise<unknown>;
}

// One peer as a card reads it: liveness plus what it last said, kept after it disconnects so the card names it instead
// of going blank. `announced` is its hello; `facts` its last `describe`.
export interface PeerState<Announced, Facts> {
    readonly online: boolean;
    readonly lastSeen?: number;
    readonly announced?: Announced;
    readonly facts?: Facts;
    // (2026-11-02) The last heartbeat's answer and when it came, while the peer holds a socket: a device's says what memory
    // its host has (hosts/host-memory.ts). Unparsed here; each door reads its own.
    readonly pinged?: Pinged;
}

// A heartbeat's answer and when it came.
export interface Pinged {
    readonly at: number;
    readonly answer: unknown;
}

// One socket as the hub holds it. `terminate`, where the socket has one, drops it at once: `close` waits out a close
// handshake that a half-open socket never answers (ws gives it 30 s), and every call riding the socket waits with it.
export interface PeerConnection<Client, Announced> {
    readonly client: Client;
    readonly close: (code: number, reason: string) => void;
    readonly terminate?: () => void;
    readonly announced: Announced;
}

interface LivePeer<Client, Announced, Facts> {
    // The id it is held under now: a rename moves a live peer to a new id without touching its socket (`rekey`), so
    // everything that outlives the attach (its heartbeat, its detach) reads this rather than the id it attached with.
    key: string;
    readonly client: Client;
    readonly close: (code: number, reason: string) => void;
    readonly hangUp: (code: number, reason: string) => void;
    readonly heartbeat: NodeJS.Timeout;
    announced: Announced;
    facts: Facts | undefined;
    lastSeen: number;
    pinged?: Pinged;
}

export interface PeerHub<Client extends PeerClient<Facts, Scopes>, Announced, Facts, Scopes> {
    // Takes over as this peer's connection, closing any old socket; the returned detach no-ops once replaced.
    readonly attach: (id: string, connection: PeerConnection<Client, Announced>) => () => void;
    // Replaces what the peer announced mid-session (e.g. a runner whose settings were just pushed).
    readonly announce: (id: string, announced: Announced) => void;
    // What the peer answered to `describe`.
    readonly observe: (id: string, facts: Facts) => void;
    // Re-asks a live peer to `describe` within a budget; keeps the last answer if away or slow, not nothing.
    readonly refresh: (id: string, timeoutMs: number) => Promise<void>;
    // Typed client for a connected peer, undefined when offline; use `mcp` instead for a reason the model can read.
    readonly client: (id: string) => Client | undefined;
    // The door's own sentence for a peer holding no socket, for a caller refusing on it.
    readonly offline: (id: string) => string;
    // Throws when offline; pass `signal` for a deadline shorter than the default tool-call ceiling.
    readonly mcp: (id: string, payload: unknown, options?: { readonly signal?: AbortSignal }) => Promise<unknown>;
    // False means nobody took it: offline, or a failed push that dropped the peer; it gets the grant on its next connect.
    readonly pushScopes: (id: string, scopes: Scopes) => Promise<boolean>;
    // Cuts a peer off now: the owner revoking it, or the capability being removed.
    readonly disconnect: (id: string, reason: string) => void;
    // Holds a peer under a new id, its socket untouched: a renamed card is a new label on the same connection, not a
    // reason to cut it. What is remembered of it (its last state, its tool table) moves with it.
    readonly rekey: (from: string, to: string) => void;
    // Last tool list this peer answered with, cached across disconnects so a turn still lists its tools.
    readonly rememberTools: (id: string, result: unknown) => void;
    readonly knownTools: (id: string) => unknown | undefined;
    readonly online: (id: string) => boolean;
    // Resolves true the moment this peer is connected and greeted (at once if it already holds a socket), false once
    // `timeoutMs` passes without one: how a call to a phone the sandbox just woke waits for it to dial in.
    readonly whenOnline: (id: string, timeoutMs: number) => Promise<boolean>;
    // The peer's client once it holds a socket other than `previous`'s, at once if it already does; undefined once
    // `timeoutMs` passes or `signal` aborts first. How a caller whose call died with a socket waits for the redial rather
    // than retrying on the socket that just failed it (runner-dispatch.ts).
    readonly reconnected: (id: string, previous: Client | undefined, timeoutMs: number, signal?: AbortSignal) => Promise<Client | undefined>;
    // Every peer holding a socket now; checked against the enrollment store by the peers invariant.
    readonly connected: () => readonly string[];
    // Those plus the ones remembered since they dropped: what a machine's environment list is built from, since a
    // distro that went to sleep is still an environment of that machine.
    readonly known: () => readonly string[];
    readonly state: (id: string) => PeerState<Announced, Facts>;
    // Told of every connect, drop, cut and rename as it happens, until the returned function is called: what a watch on
    // a peer's presence follows (hosts/away/) without diffing `connected()`. A listener that throws is logged, never the
    // hub's problem.
    readonly watch: (listener: (event: PeerPresence) => void) => () => void;
}

// What the hub tells its watchers. `connected` as a socket attaches (`replaced` when it took over from one still held);
// `disconnected` as the last one drops, with the hub's reason; `cut` when the owner revoked it or its card went, so there
// is nothing to wait for; `rekeyed` when a rename moved it to a new id.
export type PeerPresence =
    | { readonly kind: "connected"; readonly id: string; readonly replaced: boolean }
    | { readonly kind: "disconnected"; readonly id: string; readonly reason: string }
    | { readonly kind: "cut"; readonly id: string }
    | { readonly kind: "rekeyed"; readonly from: string; readonly to: string };

// What a peer door's slice builder is handed: where its enrollments live, and the one tool table every door shares.
export interface PeerDoorDeps {
    readonly historyRoot: string;
    readonly logger: Logger;
    readonly peerTools: PeerToolMemory;
}

// How long a peer has to answer for its tool table at connect; past that, whatever was remembered stands.
const TOOLS_TIMEOUT_MS = 10_000;

// What a log line says of a call to a peer that failed. A deadline that passed is the peer not answering, fully said in
// words; logged as an error it carried a stack into the timer internals and DOMException's whole table of legacy codes,
// a kilobyte a line. Anything else keeps its stack.
export const peerFailureFields = (error: unknown, deadlineMs: number): Record<string, unknown> =>
    error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
        ? { reason: `no answer within ${deadlineMs}ms` }
        : { err: error };

// One peer's heartbeat: every `heartbeatMs` a ping, its answer handed to `answered` and a failure (a deadline of one beat
// included) to `failed`, as the fields a log line says of it.
const startHeartbeat = (
    client: Pick<PeerClient<unknown, unknown>, "ping">,
    heartbeatMs: number,
    answered: (pinged: Pinged) => void,
    failed: (fields: ReturnType<typeof peerFailureFields>) => void,
): NodeJS.Timeout =>
    // allow(product-polling): a heartbeat: a half-open socket neither answers nor closes, so only an unanswered ping tells a peer is gone.
    setInterval(() => {
        void client
            .ping(undefined, { signal: AbortSignal.timeout(heartbeatMs) })
            .then((answer) => answered({ at: Date.now(), answer }))
            .catch((err: unknown) => failed(peerFailureFields(err, heartbeatMs)));
    }, heartbeatMs);

// A peer that stopped answering, or whose socket another replaced. Dropped at once where the socket allows.
const hangUp =
    <Client, Announced>(connection: PeerConnection<Client, Announced>) =>
    (code: number, reason: string): void => {
        if (connection.terminate !== undefined) {
            connection.terminate();
            return;
        }
        connection.close(code, reason);
    };

// The slice of a pino logger the hub writes through; a suite hands in a stub.
export interface PeerHubLogger {
    warn: (data: object, message: string) => void;
    info?: (data: object, message: string) => void;
}

// A peer whose ping went unanswered by the next beat: dropped, not left looking online, since the dot must mean
// reachable now, not remembered. A half-open socket neither answers nor closes, so without a deadline it would read as
// online until TCP gave up, with one more unanswered ping piling up on every beat. A ping already on its way when its
// socket was replaced fails too, and that peer is fine on its new socket: only the old one is hung up on, and the log
// says so rather than claiming a drop (it misled a diagnosis, 2026-11-04). True when the caller should drop the peer.
const unansweredPing = (
    peer: { readonly key: string; readonly hangUp: (code: number, reason: string) => void },
    current: boolean,
    { logger, domain }: { readonly logger: PeerHubLogger; readonly domain: string },
    fields: ReturnType<typeof peerFailureFields>,
): boolean => {
    peer.hangUp(1001, "no answer");
    if (!current) {
        logger.info?.({ ...fields, id: peer.key }, `${domain}: a replaced connection's last ping went unanswered; the one that replaced it is unaffected`);
        return false;
    }
    logger.warn({ ...fields, id: peer.key }, `${domain}: heartbeat failed, dropping the connection`);
    return true;
};

// Callers waiting for a peer's next socket (`reconnected`), told at attach rather than once it is greeted: a call that
// died with the old socket needs the new one, not the grant.
const attachWaiters = () => {
    const waiting = new Map<string, Set<() => void>>();
    return {
        tell: (id: string): void => {
            const waiters = waiting.get(id);
            waiting.delete(id);
            for (const tell of waiters ?? []) {
                tell();
            }
        },
        // Resolves at the peer's next attach, its deadline, or the signal's abort, whichever comes first.
        next: (id: string, timeoutMs: number, signal: AbortSignal | undefined): Promise<void> =>
            new Promise<void>((resolve) => {
                const waiters = waiting.get(id) ?? new Set<() => void>();
                waiting.set(id, waiters);
                const done = (): void => {
                    clearTimeout(timer);
                    signal?.removeEventListener("abort", done);
                    waiters.delete(done);
                    resolve();
                };
                const timer = setTimeout(done, timeoutMs);
                signal?.addEventListener("abort", done, { once: true });
                waiters.add(done);
            }),
    };
};

// Resolves true when the peer is next greeted (the hub's `arrived` tells every waiter), false once `timeoutMs` passes.
const awaitArrival = (waiting: Map<string, Set<(up: boolean) => void>>, id: string, timeoutMs: number): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
        const waiters = waiting.get(id) ?? new Set<(up: boolean) => void>();
        waiting.set(id, waiters);
        const timer = setTimeout(() => {
            waiters.delete(tell);
            if (waiters.size === 0 && waiting.get(id) === waiters) {
                waiting.delete(id);
            }
            resolve(false);
        }, timeoutMs);
        const tell = (up: boolean): void => {
            clearTimeout(timer);
            resolve(up);
        };
        waiters.add(tell);
    });

// Who is told of a peer's comings and goings (PeerHub.watch): a listener that throws is logged, and the rest still hear.
const presenceWatchers = (logger: PeerHubLogger, domain: string) => {
    const watchers = new Set<(event: PeerPresence) => void>();
    return {
        tell: (event: PeerPresence): void => {
            for (const listener of watchers) {
                try {
                    listener(event);
                } catch (err) {
                    logger.warn({ err, event }, `${domain}: a presence watcher failed`);
                }
            }
        },
        watch: (listener: (event: PeerPresence) => void): (() => void) => {
            watchers.add(listener);
            return () => void watchers.delete(listener);
        },
    };
};

const awaitNewClient = async <Client>(
    current: () => Client | undefined,
    previous: Client | undefined,
    nextAttach: (remainingMs: number) => Promise<void>,
    { timeoutMs, signal }: { readonly timeoutMs: number; readonly signal: AbortSignal | undefined },
): Promise<Client | undefined> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const client = current();
        if (client !== undefined && client !== previous) {
            return client;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0 || signal?.aborted === true) {
            return undefined;
        }
        await nextAttach(remaining);
    }
};

export const createPeerHub = <Client extends PeerClient<Facts, Scopes>, Announced, Facts, Scopes>(
    spec: PeerHubSpec,
    logger: PeerHubLogger,
    // Where tool tables outlive this process; in-memory when a caller has no durable one (tests, the bench).
    memory: PeerToolMemory = memoryPeerTools(),
): PeerHub<Client, Announced, Facts, Scopes> => {
    const live = new Map<string, LivePeer<Client, Announced, Facts>>();
    // Callers waiting for a peer to come up, by id; each is told once, by an attach or its own deadline.
    const waiting = new Map<string, Set<(up: boolean) => void>>();
    const arrived = (id: string): void => {
        const waiters = waiting.get(id);
        waiting.delete(id);
        for (const tell of waiters ?? []) {
            tell(true);
        }
    };
    const seen = new Map<string, { announced: Announced; facts: Facts | undefined; lastSeen: number }>();
    // A peer that redials after every dropped heartbeat is asked for its tools on every connect; one that never answers
    // writes that once per change of what went wrong, then hourly.
    const unlisted = createRepeatGate();
    // One file serves every door, so a peer's tools are keyed by the door they came through as well as its own name.
    const toolKey = (id: string): string => `${spec.domain}:${id}`;

    // Asked for the moment a peer connects rather than whenever a turn first happens to list them: a browser paired
    // between turns, or one whose laptop shut since, must still publish its tools rather than dropping out of the turn.
    const learnTools = async (id: string, client: Client): Promise<void> => {
        if (client.mcp === undefined || spec.listsTools === false) {
            return;
        }
        const answer = (await client.mcp(
            { jsonrpc: "2.0", id: `${spec.domain}-tools`, method: "tools/list", params: {} },
            { signal: AbortSignal.timeout(TOOLS_TIMEOUT_MS) },
        )) as { readonly result?: unknown };
        unlisted.clear(id);
        if (answer.result !== undefined) {
            // Converted here as the bridge converts a turn's own listing, so what an asleep peer publishes is byte-for
            // byte what a live one does.
            memory.set(toolKey(id), converterReadable(answer.result));
        }
    };

    // Only signal for this hub's state; never call from `refresh`, or a reader path would refetch itself forever.
    const said = (): void => publishRuntimeChange(spec.domain);

    // When each live peer attached, so a drop can say how long it had been up.
    const attachedAt = new Map<string, number>();

    const presence = presenceWatchers(logger, spec.domain);

    // Connects and drops are the device's history as the daemon saw it: without them "when did omen go away, and how
    // often does it?" had no answer short of the device's own log.
    const drop = (id: string, peer: LivePeer<Client, Announced, Facts>, reason: string): void => {
        clearInterval(peer.heartbeat);
        const now = Date.now();
        seen.set(id, { announced: peer.announced, facts: peer.facts, lastSeen: now });
        live.delete(id);
        const since = attachedAt.get(id);
        attachedAt.delete(id);
        logger.info?.({ id, reason, ...(since === undefined ? {} : { upForMs: now - since }) }, `${spec.domain}: peer disconnected (${reason})`);
        said();
        presence.tell({ kind: "disconnected", id, reason });
    };

    const attaches = attachWaiters();

    const unanswered = (peer: LivePeer<Client, Announced, Facts>, fields: ReturnType<typeof peerFailureFields>): void => {
        if (unansweredPing(peer, live.get(peer.key) === peer, { logger, domain: spec.domain }, fields)) {
            drop(peer.key, peer, "heartbeat unanswered");
        }
    };

    return {
        attach: (id, connection) => {
            const previous = live.get(id);
            if (previous !== undefined) {
                clearInterval(previous.heartbeat);
                previous.hangUp(1000, "replaced");
                live.delete(id);
            }
            const peer: LivePeer<Client, Announced, Facts> = {
                key: id,
                client: connection.client,
                close: connection.close,
                hangUp: hangUp(connection),
                heartbeat: startHeartbeat(connection.client, spec.heartbeatMs, (pinged) => (peer.pinged = pinged), (fields) => unanswered(peer, fields)),
                announced: connection.announced,
                facts: seen.get(id)?.facts,
                lastSeen: Date.now(),
            };
            live.set(id, peer);
            attaches.tell(id);
            const last = seen.get(id)?.lastSeen;
            attachedAt.set(id, Date.now());
            logger.info?.(
                { id, ...(previous === undefined ? {} : { replaced: true }), ...(last === undefined || previous !== undefined ? {} : { awayForMs: Date.now() - last }) },
                `${spec.domain}: peer connected`,
            );
            said();
            presence.tell({ kind: "connected", id, replaced: previous !== undefined });
            // Not awaited: a socket must be usable the moment it attaches, and a peer too slow to answer keeps
            // whatever tool table it last published.
            void learnTools(id, connection.client).catch((err: unknown) => {
                const fields = peerFailureFields(err, TOOLS_TIMEOUT_MS);
                const verdict = unlisted.check(id, typeof fields["reason"] === "string" ? fields["reason"] : String(err));
                if (verdict.log) {
                    const repeated = verdict.repeated > 0 ? { repeated: verdict.repeated } : {};
                    logger.warn({ ...fields, id, ...repeated }, `${spec.domain}: could not read this peer's tool list on connect`);
                }
            });
            return () => {
                const current = live.get(peer.key);
                if (current === peer) {
                    drop(peer.key, peer, "connection closed");
                }
            };
        },
        announce: (id, announced) => {
            const peer = live.get(id);
            if (peer === undefined) {
                return;
            }
            peer.announced = announced;
            peer.lastSeen = Date.now();
            said();
        },
        observe: (id, facts) => {
            const peer = live.get(id);
            if (peer === undefined) {
                return;
            }
            // A device agent says how the one before it ended (a watchdog kill, an update, a reboot) on every hello;
            // it is news only when that changed since the last hello this daemon heard.
            const exitOf = (value: Facts | undefined): unknown => (value as { readonly previousExit?: unknown } | undefined)?.previousExit;
            const previousExit = exitOf(facts);
            if (typeof previousExit === "string" && previousExit !== exitOf(peer.facts)) {
                logger.info?.({ id, previousExit }, `${spec.domain}: peer's agent restarted since it was last here`);
            }
            peer.facts = facts;
            peer.lastSeen = Date.now();
            // Fires once per hello; unlike `refresh`, safe to publish from without looping.
            said();
            // Told here rather than at attach: a peer has its grant by the time it described itself (greetPeer pushes
            // scopes first), so a call that waited for it is never refused for a grant still on its way.
            arrived(id);
        },
        refresh: async (id, timeoutMs) => {
            const peer = live.get(id);
            if (peer === undefined) {
                return;
            }
            // A failed describe isn't a card failure; the peer may have just gone, and the last answer beats nothing.
            const fresh = await peer.client.describe(undefined, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => undefined);
            if (fresh !== undefined) {
                peer.facts = fresh;
                peer.lastSeen = Date.now();
            }
        },
        client: (id) => live.get(id)?.client,
        offline: (id) => spec.offline(id),
        mcp: async (id, payload, options) => {
            const peer = live.get(id);
            if (peer === undefined || peer.client.mcp === undefined) {
                throw new Error(spec.offline(id));
            }
            peer.lastSeen = Date.now();
            return await peer.client.mcp(payload, { signal: options?.signal ?? AbortSignal.timeout(spec.callTimeoutMs) });
        },
        pushScopes: async (id, scopes) => {
            const peer = live.get(id);
            if (peer === undefined || peer.client.setScopes === undefined) {
                return false;
            }
            try {
                await peer.client.setScopes(scopes);
                return true;
            } catch (err) {
                // A peer that did not take the grant must not stay attached on the old one; it gets this one on redial.
                logger.warn({ err, id }, `${spec.domain}: could not push this peer's grant, dropping the connection`);
                peer.close(1001, "grant not delivered");
                if (live.get(id) === peer) {
                    drop(id, peer, "grant not delivered");
                }
                return false;
            }
        },
        rememberTools: (id, result) => memory.set(toolKey(id), result),
        knownTools: (id) => memory.get(toolKey(id)),
        disconnect: (id, reason) => {
            const peer = live.get(id);
            if (peer !== undefined) {
                clearInterval(peer.heartbeat);
                peer.close(1000, reason);
                live.delete(id);
            }
            // Forgotten whether or not it held a socket: a runner's container is gone before its enrollment is, so its
            // drop had already filed it under `seen`, where every runner ever removed stayed. After the close, which may
            // file it there itself.
            seen.delete(id);
            attachedAt.delete(id);
            if (peer !== undefined) {
                said();
            }
            // Told whether or not it held a socket: a computer revoked while away is as gone as one cut off mid-call.
            presence.tell({ kind: "cut", id });
        },
        rekey: (from, to) => {
            if (from === to) {
                return;
            }
            const peer = live.get(from);
            if (peer !== undefined) {
                live.delete(from);
                // Whatever held the new id is not this peer, and two sockets under one id is the thing `attach` exists
                // to prevent.
                const displaced = live.get(to);
                if (displaced !== undefined) {
                    clearInterval(displaced.heartbeat);
                    displaced.close(1000, "replaced");
                }
                peer.key = to;
                live.set(to, peer);
            }
            const remembered = seen.get(from);
            seen.delete(from);
            if (remembered !== undefined) {
                seen.set(to, remembered);
            }
            // Moved, not copied: the old id is gone, and a table left under it would list this peer's tools twice.
            const tools = memory.get(toolKey(from));
            if (tools !== undefined) {
                memory.set(toolKey(to), tools);
                memory.delete(toolKey(from));
            }
            said();
            presence.tell({ kind: "rekeyed", from, to });
        },
        online: (id) => live.has(id),
        whenOnline: (id, timeoutMs) => (live.has(id) ? Promise.resolve(true) : awaitArrival(waiting, id, timeoutMs)),
        reconnected: (id, previous, timeoutMs, signal) => awaitNewClient(() => live.get(id)?.client, previous, (remaining) => attaches.next(id, remaining, signal), { timeoutMs, signal }),
        connected: () => [...live.keys()],
        // Every peer this hub can say anything about: holding a socket now, or remembered since it dropped. What a
        // machine's environment list is built from, where `connected` alone would lose a distro that went to sleep.
        known: () => [...new Set([...live.keys(), ...seen.keys()])],
        watch: presence.watch,
        state: (id) => {
            const peer = live.get(id);
            const remembered = peer ?? seen.get(id);
            const state = {
                online: peer !== undefined,
                ...(remembered === undefined ? {} : { lastSeen: remembered.lastSeen, announced: remembered.announced }),
                ...(remembered?.facts !== undefined ? { facts: remembered.facts } : {}),
            };
            return peer?.pinged === undefined ? state : { ...state, pinged: peer.pinged };
        },
    };
};
