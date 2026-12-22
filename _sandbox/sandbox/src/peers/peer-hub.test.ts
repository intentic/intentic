import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createPeerHub, peerFailureFields, type PeerClient, type PeerPresence } from "./peer-hub.js";

/* What is left of a hub once oRPC owns the wire: the roster, liveness, and what to do when a peer goes. */

interface Facts {
    readonly os: string;
}
interface Scopes {
    readonly shell: "on" | "off";
}
interface Client extends PeerClient<Facts, Scopes> {
    describe: ReturnType<typeof jest.fn<(input?: undefined, options?: { signal?: AbortSignal }) => Promise<Facts>>>;
    setScopes: ReturnType<typeof jest.fn<(scopes: Scopes) => Promise<{ ok: true }>>>;
    ping: ReturnType<typeof jest.fn<(input?: undefined, options?: { signal?: AbortSignal }) => Promise<{ ok: true }>>>;
    mcp: ReturnType<typeof jest.fn<(payload: unknown) => Promise<unknown>>>;
}

const facts: Facts = { os: "Ubuntu 24.04" };
const logger = { warn: () => {} };
const spec = { domain: "hosts" as const, heartbeatMs: 30_000, callTimeoutMs: 60_000, offline: (id: string) => `"${id}" is not connected right now` };
const hub = () => createPeerHub<Client, { version: string }, Facts, Scopes>(spec, logger);

const fakePeer = () => {
    const closed: string[] = [];
    const client: Client = {
        describe: jest.fn(async () => facts),
        setScopes: jest.fn(async () => ({ ok: true }) as const),
        ping: jest.fn(async () => ({ ok: true }) as const),
        mcp: jest.fn(async (payload: unknown) => ({ echoed: payload })),
    };
    return {
        client,
        closed,
        connection: { client, close: (_code: number, reason: string) => void closed.push(reason), announced: { version: "0.1.0" } },
    };
};

test("an mcp call reaches the peer that was asked for", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    expect(await live.mcp("laptop", { jsonrpc: "2.0", id: 1, method: "tools/list" })).toEqual({
        echoed: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
});

test("calling an offline peer rejects with the door's own sentence", async () => {
    await expect(hub().mcp("laptop", { jsonrpc: "2.0", id: 1, method: "ping" })).rejects.toThrow(`"laptop" is not connected right now`);
});

test("a reconnect replaces the old socket and closes it", () => {
    const live = hub();
    const first = fakePeer();
    const second = fakePeer();
    live.attach("laptop", first.connection);
    live.attach("laptop", second.connection);
    expect(first.closed).toEqual(["replaced"]);
    expect(live.online("laptop")).toBe(true);
    expect(live.connected()).toEqual(["laptop"]);
});

// The stale socket's close arrives AFTER the new one attached: a laptop waking from sleep does this routinely.
test("a stale socket's detach does not unregister the peer that replaced it", () => {
    const live = hub();
    const first = fakePeer();
    const second = fakePeer();
    const detachFirst = live.attach("laptop", first.connection);
    live.attach("laptop", second.connection);
    detachFirst();
    expect(live.online("laptop")).toBe(true);
});

test("detach takes the peer offline but keeps what it told us", () => {
    const live = hub();
    const peer = fakePeer();
    const detach = live.attach("laptop", peer.connection);
    live.observe("laptop", facts);
    expect(live.state("laptop")).toMatchObject({ online: true, announced: { version: "0.1.0" }, facts });

    detach();
    const state = live.state("laptop");
    expect(state.online).toBe(false);
    expect(state.facts).toEqual(facts);
    expect(state.announced).toEqual({ version: "0.1.0" });
    expect(state.lastSeen).toBeTypeOf("number");
});

test("a fresh attach keeps the facts the peer reported last time, under the hello it just sent", () => {
    const live = hub();
    const detach = live.attach("laptop", fakePeer().connection);
    live.observe("laptop", facts);
    detach();
    const again = fakePeer();
    live.attach("laptop", { ...again.connection, announced: { version: "0.2.0" } });
    expect(live.state("laptop")).toMatchObject({ online: true, announced: { version: "0.2.0" }, facts });
});

test("announce replaces the hello's claim on a live peer and is ignored for an absent one", () => {
    const live = hub();
    live.announce("laptop", { version: "9" });
    expect(live.state("laptop")).toEqual({ online: false });
    live.attach("laptop", fakePeer().connection);
    live.announce("laptop", { version: "9" });
    expect(live.state("laptop").announced).toEqual({ version: "9" });
});

test("refresh re-asks a live peer within its budget and keeps the last answer when it does not answer", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    live.observe("laptop", facts);
    peer.client.describe.mockResolvedValueOnce({ os: "Ubuntu 25.04" });
    await live.refresh("laptop", 1_000);
    expect(live.state("laptop").facts).toEqual({ os: "Ubuntu 25.04" });
    peer.client.describe.mockRejectedValueOnce(new Error("gone"));
    await live.refresh("laptop", 1_000);
    expect(live.state("laptop").facts).toEqual({ os: "Ubuntu 25.04" });
    expect(peer.client.describe).toHaveBeenCalledTimes(2);
});

test("pushScopes reaches a connected peer and reports when there is nobody to reach", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    expect(await live.pushScopes("laptop", { shell: "on" })).toBe(true);
    expect(peer.client.setScopes).toHaveBeenCalledWith({ shell: "on" });
    expect(await live.pushScopes("desktop", { shell: "on" })).toBe(false);
});

// The oRPC link throws "Cannot send message, WebSocket is not open." when the socket closed under the push; a peer
// left attached on its old grant would enforce a boundary the owner has already moved.
test("a grant that cannot be delivered drops the peer instead of rejecting", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    peer.client.setScopes.mockRejectedValueOnce(new Error("Cannot send message, WebSocket is not open."));

    expect(await live.pushScopes("laptop", { shell: "off" })).toBe(false);
    expect(peer.closed).toEqual(["grant not delivered"]);
    expect(live.online("laptop")).toBe(false);
});

test("disconnect cuts the socket and takes the peer off the roster, forgetting what it said", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    live.observe("laptop", facts);
    live.disconnect("laptop", "revoked");
    expect(peer.closed).toEqual(["revoked"]);
    expect(live.online("laptop")).toBe(false);
    expect(live.state("laptop")).toEqual({ online: false });
    await expect(live.mcp("laptop", {})).rejects.toThrow("not connected");
});

// A runner's container is removed before its enrollment is, so its socket has always dropped by the time it is cut.
test("disconnect forgets a peer whose socket had already dropped", () => {
    const live = hub();
    for (let runner = 0; runner < 50; runner += 1) {
        const detach = live.attach(`runner-${runner}`, fakePeer().connection);
        detach();
        expect(live.known()).toEqual([`runner-${runner}`]);
        live.disconnect(`runner-${runner}`, "removed");
    }
    expect(live.known()).toEqual([]);
});

test("a watcher hears every connect, drop, cut and rename, and nothing once it stops watching", () => {
    const live = hub();
    const heard: PeerPresence[] = [];
    const unwatch = live.watch((event) => heard.push(event));
    const detach = live.attach("laptop", fakePeer().connection);
    live.attach("laptop", fakePeer().connection);
    live.rekey("laptop", "desk");
    detach();
    live.disconnect("desk", "revoked");
    live.attach("desk", fakePeer().connection)();
    live.disconnect("desk", "revoked");
    unwatch();
    live.attach("phone", fakePeer().connection);
    live.disconnect("phone", "revoked");
    expect(heard).toEqual([
        { kind: "connected", id: "laptop", replaced: false },
        { kind: "connected", id: "laptop", replaced: true },
        { kind: "rekeyed", from: "laptop", to: "desk" },
        // The replaced socket's late detach says nothing: the peer is still there under its new id.
        { kind: "cut", id: "desk" },
        { kind: "connected", id: "desk", replaced: false },
        { kind: "disconnected", id: "desk", reason: "connection closed" },
        // Revoked while away is as gone as revoked while connected.
        { kind: "cut", id: "desk" },
    ]);
});

test("a watcher that throws is logged and the others still hear", () => {
    const warned: string[] = [];
    const live = createPeerHub<Client, { version: string }, Facts, Scopes>(spec, { warn: (_data, message) => void warned.push(message) });
    const heard: string[] = [];
    live.watch(() => {
        throw new Error("boom");
    });
    live.watch((event) => heard.push(event.kind));
    live.attach("laptop", fakePeer().connection);
    live.disconnect("laptop", "revoked");
    expect(heard).toEqual(["connected", "cut"]);
    expect(warned).toEqual(["hosts: a presence watcher failed", "hosts: a presence watcher failed"]);
});

test("the tool list survives a peer going offline, so an asleep laptop stays usable in a turn", () => {
    const live = hub();
    const detach = live.attach("laptop", fakePeer().connection);
    live.rememberTools("laptop", { tools: [{ name: "run_command" }] });
    detach();
    expect(live.knownTools("laptop")).toEqual({ tools: [{ name: "run_command" }] });
});

// Waiting for a turn to list them is what left a browser connected between turns publishing nothing: it went to sleep
// before anything asked, and the turn that followed could not see it at all.
test("a peer is asked for its tools the moment it connects, not when a turn first wants them", async () => {
    const live = hub();
    const peer = fakePeer();
    peer.client.mcp.mockResolvedValueOnce({ jsonrpc: "2.0", id: "hosts-tools", result: { tools: [{ name: "screenshot" }] } });
    const detach = live.attach("laptop", peer.connection);
    await waitFor(() => expect(live.knownTools("laptop")).toEqual({ tools: [{ name: "screenshot" }] }));
    expect(peer.client.mcp).toHaveBeenCalledWith(
        { jsonrpc: "2.0", id: "hosts-tools", method: "tools/list", params: {} },
        expect.objectContaining({ signal: expect.anything() }),
    );
    detach();
    expect(live.knownTools("laptop")).toEqual({ tools: [{ name: "screenshot" }] });
});

// A peer that cannot answer at connect is the ordinary case of a dying socket, not a reason to forget what it published
// last time; nor may it take the attach down with it.
test("a peer that will not answer for its tools keeps the ones it published before", async () => {
    const live = hub();
    live.rememberTools("laptop", { tools: [{ name: "run_command" }] });
    const peer = fakePeer();
    peer.client.mcp.mockRejectedValueOnce(new Error("gone"));
    live.attach("laptop", peer.connection);
    expect(live.online("laptop")).toBe(true);
    await waitFor(() => expect(peer.client.mcp).toHaveBeenCalledTimes(1));
    expect(live.knownTools("laptop")).toEqual({ tools: [{ name: "run_command" }] });
});

// The memory outlives the process, which is the half a restart used to lose: a browser shut overnight would come back
// with no tools at all, and a turn reading its skill would find nothing to call.
test("a hub built over a memory that already holds a peer lists its tools before it ever connects", () => {
    const stored = new Map<string, unknown>([["hosts:laptop", { tools: [{ name: "run_command" }] }]]);
    const live = createPeerHub<Client, { version: string }, Facts, Scopes>(spec, logger, {
        get: (key) => stored.get(key),
        set: (key, tools) => void stored.set(key, tools),
        delete: (key) => void stored.delete(key),
    });
    expect(live.knownTools("laptop")).toEqual({ tools: [{ name: "run_command" }] });
    live.rememberTools("laptop", { tools: [{ name: "run_command" }, { name: "screenshot" }] });
    // Keyed by door as well as name, since one memory serves every door.
    expect(stored.get("hosts:laptop")).toEqual({ tools: [{ name: "run_command" }, { name: "screenshot" }] });
});

/* A lid closing does not always produce a close frame: the socket can simply stop answering. */
test("a peer that stops answering the heartbeat is dropped", async () => {
    jest.useFakeTimers();
    try {
        const live = hub();
        const peer = fakePeer();
        peer.client.ping.mockRejectedValue(new Error("gone"));
        live.attach("laptop", peer.connection);
        expect(live.online("laptop")).toBe(true);
        await advanceTimersByTimeAsync(31_000);
        expect(live.online("laptop")).toBe(false);
        expect(peer.closed).toEqual(["no answer"]);
    } finally {
        jest.useRealTimers();
    }
});

// Half-open: the socket neither answers nor closes, so the ping hangs rather than rejecting. Only its deadline can
// tell this peer from a healthy one.
test("a ping that goes unanswered until the next beat drops the peer", async () => {
    jest.useFakeTimers();
    try {
        const live = hub();
        const peer = fakePeer();
        const hangs = (_input?: undefined, options?: { signal?: AbortSignal }): Promise<{ ok: true }> =>
            new Promise((_resolve, reject) =>
                options?.signal?.addEventListener("abort", () => reject(new Error("no answer in time")), { once: true }),
            );
        peer.client.ping.mockImplementation(hangs);
        live.attach("laptop", peer.connection);
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        expect(live.online("laptop")).toBe(true);
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        expect(live.online("laptop")).toBe(false);
        expect(peer.closed).toEqual(["no answer"]);
    } finally {
        jest.useRealTimers();
    }
});

test("a healthy peer stays online across heartbeats, at the door's own cadence", async () => {
    jest.useFakeTimers();
    try {
        const live = createPeerHub<Client, { version: string }, Facts, Scopes>({ ...spec, heartbeatMs: 20_000 }, logger);
        const peer = fakePeer();
        live.attach("laptop", peer.connection);
        await advanceTimersByTimeAsync(65_000);
        expect(peer.client.ping).toHaveBeenCalledTimes(3);
        expect(live.online("laptop")).toBe(true);
    } finally {
        jest.useRealTimers();
    }
});

// (2026-11-02) A device's heartbeat answer carries its host's memory, which the room gate reads off the hub.
test("the last heartbeat's answer is kept with its time while the peer is online, and goes when it drops", async () => {
    jest.useFakeTimers();
    try {
        const live = hub();
        const peer = fakePeer();
        live.attach("laptop", peer.connection);
        expect(live.state("laptop").pinged).toBeUndefined();
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        expect(live.state("laptop").pinged).toEqual({ at: expect.any(Number), answer: { ok: true } });
        peer.client.ping.mockRejectedValue(new Error("gone"));
        await advanceTimersByTimeAsync(spec.heartbeatMs + 1_000);
        expect(live.state("laptop")).toMatchObject({ online: false });
        expect(live.state("laptop").pinged).toBeUndefined();
    } finally {
        jest.useRealTimers();
    }
});

// A renamed card is a new label on the same connection: the socket stays, its calls reach the same peer under the new
// id, and what was remembered of it moves too. Only the old id reads as gone.
test("a rekeyed peer keeps its socket and answers under its new id", async () => {
    const live = hub();
    const peer = fakePeer();
    const detach = live.attach("rog", peer.connection);
    live.rememberTools("rog", { tools: [{ name: "run_command" }] });
    live.rekey("rog", "desk");
    expect(peer.closed).toEqual([]);
    expect(live.connected()).toEqual(["desk"]);
    expect(live.online("rog")).toBe(false);
    expect(await live.mcp("desk", { jsonrpc: "2.0", id: 1, method: "ping" })).toEqual({ echoed: { jsonrpc: "2.0", id: 1, method: "ping" } });
    expect(live.knownTools("desk")).toEqual({ tools: [{ name: "run_command" }] });
    // Moved, not copied: the old id holds nothing, so its tools are not listed twice.
    expect(live.knownTools("rog")).toBeUndefined();
    // Its socket closing later drops it under the id it is held by now, not the one it attached with.
    detach();
    expect(live.online("desk")).toBe(false);
    expect(live.state("desk").announced).toEqual({ version: "0.1.0" });
});

test("a rekeyed peer's heartbeat still drops it under its new id", async () => {
    jest.useFakeTimers();
    try {
        const live = hub();
        const peer = fakePeer();
        live.attach("rog", peer.connection);
        live.rekey("rog", "desk");
        peer.client.ping.mockRejectedValue(new Error("gone"));
        await advanceTimersByTimeAsync(31_000);
        expect(live.online("desk")).toBe(false);
        expect(peer.closed).toEqual(["no answer"]);
    } finally {
        jest.useRealTimers();
    }
});

test("a caller waiting for a peer is told once it has connected and described itself, not merely attached", async () => {
    const live = hub();
    const peer = fakePeer();
    let told: boolean | undefined;
    const waiting = live.whenOnline("phone", 5_000).then((up) => {
        told = up;
    });
    live.attach("phone", peer.connection);
    await Promise.resolve();
    expect(told).toBeUndefined();
    live.observe("phone", facts);
    await waiting;
    expect(told).toBe(true);
    expect(await live.whenOnline("phone", 5_000)).toBe(true);
});

test("a peer that never comes leaves its waiter told no at the deadline", async () => {
    jest.useFakeTimers();
    try {
        const waiting = hub().whenOnline("phone", 20_000);
        await advanceTimersByTimeAsync(20_000);
        expect(await waiting).toBe(false);
    } finally {
        jest.useRealTimers();
    }
});

// A peer that never answers for its tools redials after every dropped heartbeat; each connect used to write a timeout,
// stack and DOMException code table included.
test("a peer that times out listing its tools on every connect is logged once, in words", async () => {
    const warned: Record<string, unknown>[] = [];
    const live = createPeerHub<Client, { version: string }, Facts, Scopes>(spec, { warn: (data) => void warned.push(data as Record<string, unknown>) });
    for (let connect = 0; connect < 3; connect += 1) {
        const peer = fakePeer();
        peer.client.mcp.mockImplementation(async () => {
            throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        });
        live.attach("laptop", peer.connection);
    }
    await waitFor(() => expect(warned).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warned).toEqual([{ reason: "no answer within 10000ms", id: "laptop" }]);
});

test("only a failure that is not a deadline keeps its stack", () => {
    expect(peerFailureFields(new DOMException("aborted", "TimeoutError"), 30_000)).toEqual({ reason: "no answer within 30000ms" });
    const boom = new Error("Cannot send message, WebSocket is not open.");
    expect(peerFailureFields(boom, 30_000)).toEqual({ err: boom });
});

test("connects and drops are logged with why and for how long, and a changed previous exit once", () => {
    const said: { message: string; data: Record<string, unknown> }[] = [];
    const record = (data: object, message: string): void => void said.push({ message, data: data as Record<string, unknown> });
    const live = createPeerHub<Client, { version: string }, Facts & { previousExit?: string }, Scopes>(spec, { warn: record, info: record });
    const peer = fakePeer();
    const detach = live.attach("laptop", peer.connection);
    live.observe("laptop", { os: "Ubuntu 24.04", previousExit: "the watchdog stopped it" });
    live.observe("laptop", { os: "Ubuntu 24.04", previousExit: "the watchdog stopped it" });
    detach();
    expect(said.map((line) => line.message)).toEqual([
        "hosts: peer connected",
        "hosts: peer's agent restarted since it was last here",
        "hosts: peer disconnected (connection closed)",
    ]);
    expect(said[2]?.data).toMatchObject({ id: "laptop", reason: "connection closed", upForMs: expect.any(Number) });
    live.attach("laptop", fakePeer().connection);
    expect(said[3]?.data).toMatchObject({ id: "laptop", awayForMs: expect.any(Number) });
});

/* 2026-11-04: a runner redialled after its socket went half-open. The parent replaced the old socket with a graceful
   close it never got an answer to, so every call on it hung for ws's 30 s close handshake, and the old socket's last
   ping then read in the log as the new connection being dropped. */

test("a replaced socket is hung up on at once where it can be, not asked to close", () => {
    const live = hub();
    const first = fakePeer();
    const terminated: string[] = [];
    live.attach("laptop", { ...first.connection, terminate: () => void terminated.push("first") });
    live.attach("laptop", fakePeer().connection);
    expect(terminated).toEqual(["first"]);
    expect(first.closed).toEqual([]);
});

test("a ping still on its way when its socket was replaced neither drops the new socket nor says it did", async () => {
    jest.useFakeTimers();
    try {
        const said: string[] = [];
        const record = (_data: object, message: string): void => void said.push(message);
        const live = createPeerHub<Client, { version: string }, Facts, Scopes>(spec, { warn: record, info: record });
        const first = fakePeer();
        let failPing: (error: Error) => void = () => undefined;
        first.client.ping.mockImplementation(
            () =>
                new Promise((_resolve, reject) => {
                    failPing = reject;
                }),
        );
        live.attach("laptop", first.connection);
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        const second = fakePeer();
        live.attach("laptop", second.connection);
        failPing(new Error("no answer"));
        await advanceTimersByTimeAsync(0);
        expect(live.online("laptop")).toBe(true);
        expect(live.client("laptop")).toBe(second.client);
        expect(said.filter((message) => message.includes("dropping"))).toEqual([]);
        expect(said).toContain("hosts: a replaced connection's last ping went unanswered; the one that replaced it is unaffected");
    } finally {
        jest.useRealTimers();
    }
});

test("reconnected answers the peer's next socket, never the one the caller already has", async () => {
    const live = hub();
    const first = fakePeer();
    live.attach("laptop", first.connection);
    const waiting = live.reconnected("laptop", first.client, 60_000);
    const second = fakePeer();
    live.attach("laptop", second.connection);
    expect(await waiting).toBe(second.client);
    // Already holding a socket other than the caller's: answered at once.
    expect(await live.reconnected("laptop", first.client, 60_000)).toBe(second.client);
});

test("reconnected gives up at its deadline, or when the caller stops waiting", async () => {
    const live = hub();
    expect(await live.reconnected("laptop", undefined, 10)).toBeUndefined();
    const stop = new AbortController();
    const waiting = live.reconnected("laptop", undefined, 60_000, stop.signal);
    stop.abort();
    expect(await waiting).toBeUndefined();
});

test("a door that publishes no tools is not asked for them as it connects", async () => {
    const live = createPeerHub<Client, { version: string }, Facts, Scopes>({ ...spec, listsTools: false }, logger);
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(peer.client.mcp).not.toHaveBeenCalled();
});
