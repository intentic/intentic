import { createHash } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { pollUntil } from "@intentic/base/async";
import { type Pump, pumpTcpWebSocket } from "@intentic/base/ws-tcp-pump";
import type { Log } from "@intentic/local-agent";
import type { Dialed } from "../daemon-base.js";
import { type Pairing, pairingTransport } from "./config.js";
import { type SyncEnvironment, syncEnvironment } from "./environment.js";

// A loopback port on this machine that is the sandbox's sshd: Mutagen speaks only SSH, so something must front it
// with TCP. One socket per SSH connection, opened on demand, closed with it; a failed socket just fails the TCP
// connection since Mutagen retries on its own.
// ssh ─→ 127.0.0.1:<port> [here] ─wss→ <sandbox>/system/sync/ssh ─→ 127.0.0.1:22 [in the sandbox]

// Loopback port for a sandbox's SSH endpoint, derived from its id: stable, and clear of the sandbox daemon's own
// loopback band (28000-31999 in @intentic/sandbox-run) derived from the same digest. Below Linux's ephemeral floor.
// Exported for the test that holds both to `portBands.syncSsh` in sandbox-run's names.fixture.json, the record the
// daemon band and the Rust readers are checked against too, so moving either band fails a test.
export const SSH_PORT_BASE = 24000;
export const SSH_PORT_SPAN = 4000;

// (2026-10-05) A WSL DISTRO DERIVES ITS PORTS IN A BAND OF ITS OWN. Under WSL's mirrored networking a distro's loopback
// IS the Windows side's, so a PC whose Windows side and a distro both paired one sandbox derived one port twice: the
// second listener failed with EADDRINUSE and that environment's file sync had no transport at all. A distro now hashes
// its own name in with the id and lands in 20000-23999, so it can never derive a port the Windows side (or a Mac, or a
// plain Linux box, all still in 24000-27999 exactly as before) derives; nothing outside WSL moves. A distro's ports move
// once, at the first start of this build, which costs nothing: the ssh config block is rewritten from the same rule at
// every start, and known_hosts keys an entry by its alias (HostKeyAlias), not its port.
const WSL_PORT_BASE = 20000;

// The pre-2026-10-05 derivation, still every native environment's: a sandbox id's first six hex digits.
const legacyOffset = (sandboxId: string): number => {
    // The id may be 12 hex or a sanitized alias; digits are taken from wherever they are, not a fixed offset, since
    // only a stable one-id-to-one-port mapping matters.
    const hex = (/[0-9a-f]{6}/i.exec(sandboxId)?.[0] ?? "000000").toLowerCase();
    return Number.parseInt(hex, 16) % SSH_PORT_SPAN;
};

export const syncSshPort = (sandboxId: string, environment: SyncEnvironment = syncEnvironment()): number => {
    if (!environment.wsl) {
        return SSH_PORT_BASE + legacyOffset(sandboxId);
    }
    const digest = createHash("sha256").update(`${environment.name}\0${sandboxId}`).digest();
    return WSL_PORT_BASE + (digest.readUInt32BE(0) % SSH_PORT_SPAN);
};

// Every port this environment's alias for a sandbox was ever bound to: today's, and the pre-2026-10-05 one a distro
// derived before its band moved. What a known_hosts cleanup strips (`[alias]:port` spellings).
export const syncSshPorts = (sandboxId: string, environment: SyncEnvironment = syncEnvironment()): readonly number[] => [
    ...new Set([syncSshPort(sandboxId, environment), SSH_PORT_BASE + legacyOffset(sandboxId)]),
];

// The socket URL for a resolved base, ws-scheme, at the transport route. One prefix swap covers both
// `https://`→`wss://` and the loopback shortcut's plain `http://`→`ws://`, since the trailing `s` (or lack of it)
// survives either way.
const sshSocketUrl = (base: string): string => `${base.replace(/\/$/, "").replace(/^http/, "ws")}/system/sync/ssh`;

// TCP accept always succeeds locally, so an unreachable sandbox fails only inside a WebSocket that may never
// resolve, stalling ssh and everything waiting on it. Short, since a healthy sandbox settles under a second and
// Mutagen redials anyway.
const OPEN_TIMEOUT_MS = 10_000;

// (2026-10-21) A LOOPBACK STREAM THAT DOES NOT OPEN FALLS BACK TO THE PUBLIC ADDRESS, for that very connection. On a
// fresh sandbox the daemon's loopback listener answers /health, so this agent dials it, and a few seconds later moves
// that listener onto TLS (its loopback certificate arrives); on rog that day every ssh stream dialled through it for the
// next 36 seconds either failed at once or hung for the whole 10 s above, while the daemon's public address answered,
// and a new sandbox's first copy waited behind Mutagen's redials. The loopback verdict was kept for the watcher's life
// and nothing told it a stream had failed. Now a loopback daemon gets the few seconds a loopback answer takes; past them,
// or on its failure, the same connection is dialled again at the public address, and the verdict is marked stale so the
// next pass probes again (daemon-base.ts `failed`).
const LOOPBACK_OPEN_TIMEOUT_MS = 3_000;

export interface TunnelTarget {
    readonly sandboxId: string;
    // Where this pairing's daemon is dialled this pass (daemon-base.ts), not necessarily its public address.
    readonly base: string;
    readonly syncToken: string;
    // The public address, when `base` is the loopback shortcut: where a stream that will not open there is dialled next.
    readonly fallback?: string;
}

// Only pairings with a sync token get a transport; otherwise a bound listener would accept ssh and fail every
// connection, worse than none. A pairing reached through Docker (endpoint.ts) needs none either: nothing of it rides
// ssh. Bases arrive pre-resolved, shared with the ports poll and report, avoiding a third probe.
// (2026-10-05) Nor does a sandbox the platform or this machine says is gone (gone.ts): a listener for it only answers
// ssh with a socket that fails, and the watcher no longer dials it. It comes back with the sandbox's first answer.
export const tunnelTargets = (dialed: readonly Dialed<Pairing>[]): readonly TunnelTarget[] =>
    dialed.flatMap(({ pairing, base }) => {
        if (pairing.syncToken === undefined || pairingTransport(pairing) === "docker" || pairing.goneSince !== undefined) {
            return [];
        }
        const target: TunnelTarget = { sandboxId: pairing.sandboxId, base, syncToken: pairing.syncToken };
        const floor = pairing.sandboxUrl.replace(/\/$/, "");
        return [floor === base ? target : { ...target, fallback: floor }];
    });

// One TCP connection's bridge while it is being dialled and once it is open: what both halves below share.
interface Bridge {
    readonly socket: Socket;
    readonly target: TunnelTarget;
    readonly onError: (message: string) => void;
    readonly onLoopbackFailed: () => void;
    // ssh's version banner can arrive before the socket opens, so early bytes are queued, not dropped; the socket
    // stays paused until open, bounding the queue to one read. A fallback dial keeps the same queue.
    readonly queued: Buffer[];
    readonly early: (chunk: Buffer) => void;
    pump: Pump | undefined;
    ws: WebSocket | undefined;
    handshake: NodeJS.Timeout | undefined;
    closed: boolean;
}

const closeBridge = (bridge: Bridge): void => {
    if (bridge.closed) {
        return;
    }
    bridge.closed = true;
    bridge.pump?.stop();
    clearTimeout(bridge.handshake);
    bridge.socket.destroy();
    const { ws } = bridge;
    if (ws !== undefined && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
    }
};

// One dial of the stream at `base`; `next` is where it goes when this one does not open, none for the last.
const dialStream = (bridge: Bridge, base: string, timeoutMs: number, next: string | undefined): void => {
    const { socket, target } = bridge;
    // The credential goes on the request, not the URL, since a query string ends up in logs. The cast works around
    // the DOM lib typing this argument as subprotocols; both Node's undici and Bun accept a headers object there.
    const current = new WebSocket(sshSocketUrl(base), { headers: { "x-intentic-sync": target.syncToken } } as never);
    current.binaryType = "arraybuffer";
    bridge.ws = current;
    let opened = false;
    // Whether this dial already ended, one way or the other: an error is followed by a close, and only one counts.
    let settled = false;
    const unopened = (message: string): void => {
        if (settled || bridge.closed) {
            return;
        }
        settled = true;
        clearTimeout(bridge.handshake);
        if (next === undefined) {
            bridge.onError(message);
            closeBridge(bridge);
            return;
        }
        bridge.onLoopbackFailed();
        if (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING) {
            current.close();
        }
        dialStream(bridge, next, OPEN_TIMEOUT_MS, undefined);
    };
    // A handshake that never resolves is invisible to ssh; ending the TCP connection is the only way to surface it,
    // so the caller fails in seconds instead of hanging on its own timeout.
    bridge.handshake = setTimeout(
        () => unopened(`the sync transport to ${target.sandboxId} did not open within ${timeoutMs / 1000}s: the sandbox is not answering`),
        timeoutMs,
    );
    // Both directions through the pump the daemon's end runs too (@intentic/base/ws-tcp-pump). This WebSocket cannot
    // pause, so a Mutagen that stops reading costs this stream past the pump's ceiling rather than unbounded memory.
    current.addEventListener("open", () => {
        if (settled || bridge.closed) {
            return;
        }
        opened = true;
        settled = true;
        clearTimeout(bridge.handshake); // the stream is up; from here a long-lived connection is the point, not a symptom
        socket.off("data", bridge.early);
        bridge.pump = pumpTcpWebSocket(
            socket,
            { send: (frame) => current.send(frame), bufferedAmount: () => current.bufferedAmount },
            {
                queued: bridge.queued.splice(0),
                onOverflow: () => {
                    bridge.onError(`the sync transport to ${target.sandboxId} was dropped: ssh stopped reading what the sandbox sent`);
                    closeBridge(bridge);
                },
            },
        );
    });
    current.addEventListener("message", (event: MessageEvent) => {
        if (opened) {
            bridge.pump?.inbound(event.data);
        }
    });
    // A WebSocket error event's message says nothing useful; a user needs which sandbox failed, which the log line
    // already carries. An error is followed by a close; an unopened dial's goes to the fallback, if it has one.
    const ended = (): void => {
        if (opened) {
            closeBridge(bridge);
            return;
        }
        unopened(`the sync transport to ${target.sandboxId} could not be opened`);
    };
    current.addEventListener("error", () => {
        if (opened) {
            bridge.onError(`the sync transport to ${target.sandboxId} could not be opened`);
        }
        ended();
    });
    current.addEventListener("close", ended);
};

// Bridges one accepted TCP connection to one WebSocket. Exported so a test can drive it without binding a real
// listener. `onLoopbackFailed` hears that the loopback base let a stream down, so the caller can probe it again.
export const bridgeConnection = (
    socket: Socket,
    target: TunnelTarget,
    onError: (message: string) => void,
    onLoopbackFailed: () => void = () => undefined,
): void => {
    const queued: Buffer[] = [];
    const bridge: Bridge = {
        socket,
        target,
        onError,
        onLoopbackFailed,
        queued,
        early: (chunk) => {
            queued.push(chunk);
        },
        pump: undefined,
        ws: undefined,
        handshake: undefined,
        closed: false,
    };
    socket.pause();
    socket.on("data", bridge.early);
    socket.on("close", () => closeBridge(bridge));
    socket.on("error", () => closeBridge(bridge));
    dialStream(bridge, target.base, target.fallback === undefined ? OPEN_TIMEOUT_MS : LOOPBACK_OPEN_TIMEOUT_MS, target.fallback);
};

// Don't add an HTTP-GET diagnosis for a WebSocket error: this route exists only as an upgrade, so a plain GET
// 404s even on a healthy sandbox, producing a confident but wrong diagnosis.

// Starts listening for this pairing; resolves once bound, so a caller handing the port to ssh doesn't race it.
// EADDRINUSE is reported, not thrown, so one taken port doesn't take down other pairings' tunnels.
export const startSshTunnel = async (
    target: TunnelTarget,
    log: Log,
    onLoopbackFailed: (sandboxId: string) => void = () => undefined,
): Promise<(() => Promise<void>) | undefined> => {
    const port = syncSshPort(target.sandboxId);
    const sockets = new Set<Socket>();
    let toldFallback = false;
    const server: Server = createServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        bridgeConnection(socket, target, (message) => log(message), () => {
            onLoopbackFailed(target.sandboxId);
            // Said once per listener: Mutagen dials several streams, and each would say the same.
            if (!toldFallback) {
                toldFallback = true;
                log(`  sync transport for ${target.sandboxId}: the loopback daemon did not open the stream, so it went through ${target.fallback ?? "the public address"}`);
            }
        });
    });
    const bound = await new Promise<boolean>((resolve) => {
        server.once("error", (error: NodeJS.ErrnoException) => {
            log(
                error.code === "EADDRINUSE"
                    ? `port ${port} is already taken, so ${target.sandboxId} has no sync transport on this machine. Free it and restart the mirror watcher.`
                    : `the sync transport for ${target.sandboxId} could not listen on ${port}: ${error.message}`,
            );
            resolve(false);
        });
        server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (!bound) {
        return undefined;
    }
    return async (): Promise<void> => {
        for (const socket of sockets) {
            socket.destroy();
        }
        await new Promise<void>((resolve) => server.close(() => resolve()));
    };
};

// Every pairing's transport, held by the mirror watcher process rather than a second thing to keep alive.
// Reconciled, not started once, so a concurrent setup/uninstall adds or drops a pairing's transport without
// restarting this process.
// `signal` retires the pool for good: a reconcile after it binds nothing, and a bind it lands on midway is released at
// once. A watcher loop abandoned for a stall (mirror.ts) has its pool stopped, and may come back from its stuck step
// still mid-pass; it must not take a sandbox's port again from the loop that replaced it.
export const createTunnelPool = (log: Log, signal?: AbortSignal, onLoopbackFailed?: (sandboxId: string) => void) => {
    // The base and token each live listener was bound for, beside its stop: a listener closes over both, so the pool
    // must remember what it was told.
    const running = new Map<string, Pick<TunnelTarget, "base" | "syncToken"> & { readonly stop: () => Promise<void> }>();
    // Read through a call: a bind awaited in between may land after the pool was retired.
    const retired = (): boolean => signal?.aborted === true;
    return {
        reconcile: async (targets: readonly TunnelTarget[]): Promise<void> => {
            if (retired()) {
                return;
            }
            const wanted = new Set(targets.map((target) => target.sandboxId));
            for (const [sandboxId, held] of running) {
                if (!wanted.has(sandboxId)) {
                    running.delete(sandboxId);
                    // Listeners are released in order.
                    await held.stop();
                    log(`  sync transport for ${sandboxId} stopped: it is no longer paired, or its sandbox is gone or asleep`);
                }
            }
            for (const target of targets) {
                const held = running.get(target.sandboxId);
                if (held?.base === target.base && held.syncToken === target.syncToken) {
                    continue;
                }
                // A moved base needs a rebind: bridgeConnection captures the target, so a listener bound before a
                // promotion would keep dialing the old address. So does a new token (2026-12-29): a sandbox set up
                // again kept its old listener, which presented the token that setup had just retired, and no stream
                // opened until the agent restarted. Drops live connections, but Mutagen redials within seconds
                // regardless.
                if (held !== undefined) {
                    running.delete(target.sandboxId);
                    // The old listener must release the port first.
                    await held.stop();
                    log(
                        held.base === target.base
                            ? `  sync transport for ${target.sandboxId} taking up its new sync token`
                            : `  sync transport for ${target.sandboxId} moving to ${target.base}`,
                    );
                }
                // ditto: a bind per pairing, serialized on purpose
                const stop = await startSshTunnel(target, log, onLoopbackFailed);
                if (stop !== undefined && retired()) {
                    await stop();
                    return;
                }
                if (stop !== undefined) {
                    running.set(target.sandboxId, { base: target.base, syncToken: target.syncToken, stop });
                    log(`  sync transport for ${target.sandboxId} listening on 127.0.0.1:${syncSshPort(target.sandboxId)}`);
                }
            }
        },
        stopAll: async (): Promise<void> => {
            const held = [...running.values()];
            running.clear();
            await Promise.all(held.map(async ({ stop }) => await stop()));
        },
    };
};

// Waits until a transport accepts, or gives up. `setup` needs this since it hands the port to ssh right after
// writing the config, but the watcher it just restarted is what actually binds it.
const READY_POLL_MS = 100;

export const tunnelReady = (port: number, timeoutMs: number): Promise<boolean> =>
    pollUntil(
        () =>
            new Promise<boolean>((resolve) => {
                const probe = connect(port, "127.0.0.1");
                const settle = (value: boolean): void => {
                    probe.destroy();
                    resolve(value);
                };
                probe.once("connect", () => settle(true));
                probe.once("error", () => settle(false));
            }),
        { intervalMs: READY_POLL_MS, timeoutMs },
    );
