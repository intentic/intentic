import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createPeerHub, type PeerClient, type PeerPresence } from "./peer-hub.js";
import { memoryPeerTools } from "./peer-tool-memory.js";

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
const spec = { domain: "hosts" as const, heartbeatMs: 30_000, callTimeoutMs: 60_000, offline: (id: string) => `"${id}" is not connected right now` };
const hub = (memory = memoryPeerTools(), over: { readonly listsTools?: boolean } = {}) =>
    createPeerHub<Client, { version: string }, Facts, Scopes>({ ...spec, ...over }, { warn: () => {} }, memory);

const fakePeer = () => {
    const closed: string[] = [];
    const client: Client = {
        describe: jest.fn(async () => facts),
        setScopes: jest.fn(async () => ({ ok: true }) as const),
        ping: jest.fn(async () => ({ ok: true }) as const),
        mcp: jest.fn(async (payload: unknown) => ({ echoed: payload })),
    };
    return { client, closed, connection: { client, close: (_code: number, reason: string) => void closed.push(reason), announced: { version: "0.1.0" } } };
};

test("a call reaches the peer it was asked for, and an offline one rejects with the door's own sentence", async () => {
    const live = hub();
    live.attach("laptop", fakePeer().connection);
    const call = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect(await live.mcp("laptop", call)).toEqual({ echoed: call });
    await expect(live.mcp("desktop", call)).rejects.toThrow(`"desktop" is not connected right now`);
});

// The stale socket's close arrives AFTER the new one attached: a laptop waking from sleep does this routinely. Where it can
// be, the old one is hung up on rather than asked to close: a graceful close of a half-open socket is never answered, and
// every call on it hung for ws's 30 s close handshake (2026-11-04).
test("a reconnect takes over from the old socket, whose late close does not unregister it", () => {
    const live = hub();
    const [first, second] = [fakePeer(), fakePeer()];
    const terminated: string[] = [];
    const detachFirst = live.attach("laptop", first.connection);
    const detachSecond = live.attach("laptop", { ...second.connection, terminate: () => void terminated.push("second") });
    expect(first.closed).toEqual(["replaced"]);
    live.attach("laptop", fakePeer().connection);
    expect([terminated, second.closed]).toEqual([["second"], []]);
    detachFirst();
    detachSecond();
    expect(live.connected()).toEqual(["laptop"]);
});

test("a peer that dropped keeps what it said, under the hello of its next connect; one cut off is forgotten", () => {
    const live = hub();
    const detach = live.attach("laptop", fakePeer().connection);
    live.observe("laptop", facts);
    detach();
    expect(live.state("laptop")).toEqual({ online: false, facts, announced: { version: "0.1.0" }, lastSeen: expect.any(Number) });
    live.attach("laptop", { ...fakePeer().connection, announced: { version: "0.2.0" } })();
    expect(live.state("laptop")).toMatchObject({ announced: { version: "0.2.0" }, facts });
    // A runner's container is removed before its enrollment is, so its socket has always dropped by the time it is cut.
    live.disconnect("laptop", "removed");
    expect(live.known()).toEqual([]);

    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    live.disconnect("laptop", "revoked");
    expect(peer.closed).toEqual(["revoked"]);
    expect(live.state("laptop")).toEqual({ online: false });
});

test("refresh re-asks a live peer and keeps the last answer when it does not answer", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    peer.client.describe.mockResolvedValueOnce({ os: "Ubuntu 25.04" });
    await live.refresh("laptop", 1_000);
    peer.client.describe.mockRejectedValueOnce(new Error("gone"));
    await live.refresh("laptop", 1_000);
    expect(live.state("laptop").facts).toEqual({ os: "Ubuntu 25.04" });
});

// The oRPC link throws when the socket closed under the push; a peer left attached on its old grant would enforce a
// boundary the owner has already moved.
test("a grant reaches a connected peer, and one that cannot be delivered drops the peer instead of rejecting", async () => {
    const live = hub();
    const peer = fakePeer();
    live.attach("laptop", peer.connection);
    expect(await live.pushScopes("laptop", { shell: "on" })).toBe(true);
    expect(await live.pushScopes("desktop", { shell: "on" })).toBe(false);
    peer.client.setScopes.mockRejectedValueOnce(new Error("Cannot send message, WebSocket is not open."));
    expect(await live.pushScopes("laptop", { shell: "off" })).toBe(false);
    expect(peer.closed).toEqual(["grant not delivered"]);
    expect(live.online("laptop")).toBe(false);
});

test("a watcher hears every connect, drop, cut and rename until it stops watching, whatever another watcher throws", () => {
    const live = hub();
    const heard: PeerPresence[] = [];
    live.watch(() => {
        throw new Error("boom");
    });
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

// Waiting for a turn to list them is what left a browser connected between turns publishing nothing: it went to sleep
// before anything asked, and the turn that followed could not see it at all.
test("a peer is asked for its tools as it connects, and they outlive its socket, a connect it does not answer and the hub", async () => {
    const memory = memoryPeerTools();
    const live = hub(memory);
    const tools = { tools: [{ name: "screenshot" }] };
    const peer = fakePeer();
    peer.client.mcp.mockResolvedValueOnce({ jsonrpc: "2.0", id: "hosts-tools", result: tools });
    const detach = live.attach("laptop", peer.connection);
    await waitFor(() => expect(live.knownTools("laptop")).toEqual(tools));
    detach();
    const silent = fakePeer();
    silent.client.mcp.mockRejectedValueOnce(new Error("gone"));
    live.attach("laptop", silent.connection);
    await waitFor(() => expect(silent.client.mcp).toHaveBeenCalledTimes(1));
    expect(live.online("laptop")).toBe(true);
    expect(live.knownTools("laptop")).toEqual(tools);
    expect(hub(memory).knownTools("laptop")).toEqual(tools);

    // A door that publishes none is not asked.
    const runner = fakePeer();
    hub(memory, { listsTools: false }).attach("rig", runner.connection);
    expect(runner.client.mcp).toHaveBeenCalledTimes(0);
});

describe("the heartbeat", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    // A lid closing does not always produce a close frame. Half-open, the socket neither answers nor closes, so the ping
    // hangs rather than rejecting: only its deadline can tell this peer from a healthy one.
    test("a peer that answers stays, with its last answer kept; one whose ping hangs or fails is dropped, a renamed one too", async () => {
        const live = hub();
        const peers = { well: fakePeer(), failing: fakePeer(), hanging: fakePeer() };
        for (const [id, peer] of Object.entries(peers)) {
            live.attach(id, peer.connection);
        }
        live.rekey("failing", "renamed");
        peers.failing.client.ping.mockResolvedValueOnce({ ok: true }).mockRejectedValue(new Error("gone"));
        peers.hanging.client.ping.mockImplementation(
            (_input, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("no answer in time")), { once: true })),
        );
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        expect(live.connected().toSorted()).toEqual(["hanging", "renamed", "well"]);
        expect(live.state("renamed").pinged).toEqual({ at: expect.any(Number), answer: { ok: true } });
        await advanceTimersByTimeAsync(spec.heartbeatMs + 1_000);
        expect(live.connected()).toEqual(["well"]);
        expect(live.state("renamed").pinged).toBeUndefined();
        expect([peers.failing.closed, peers.hanging.closed]).toEqual([["no answer"], ["no answer"]]);
    });

    test("a ping still on its way when its socket was replaced does not drop the new socket", async () => {
        const live = hub();
        const [first, second] = [fakePeer(), fakePeer()];
        const ping = Promise.withResolvers<{ ok: true }>();
        first.client.ping.mockImplementation(() => ping.promise);
        live.attach("laptop", first.connection);
        await advanceTimersByTimeAsync(spec.heartbeatMs);
        live.attach("laptop", second.connection);
        ping.reject(new Error("no answer"));
        await advanceTimersByTimeAsync(0);
        expect(live.client("laptop")).toBe(second.client);
    });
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
    expect(await live.mcp("desk", { id: 1 })).toEqual({ echoed: { id: 1 } });
    // Moved, not copied: the old id holds nothing, so its tools are not listed twice.
    expect([live.knownTools("desk"), live.knownTools("rog")]).toEqual([{ tools: [{ name: "run_command" }] }, undefined]);
    // Its socket closing later drops it under the id it is held by now, not the one it attached with.
    detach();
    expect(live.state("desk")).toMatchObject({ online: false, announced: { version: "0.1.0" } });
});

test("a caller waiting for a peer is told once it has described itself, not merely attached, or no at its deadline", async () => {
    const live = hub();
    let told: boolean | undefined;
    const waiting = live.whenOnline("phone", 5_000).then((up) => (told = up));
    live.attach("phone", fakePeer().connection);
    await new Promise((resolve) => setImmediate(resolve));
    expect(told).toBeUndefined();
    live.observe("phone", facts);
    expect(await waiting).toBe(true);
    expect(await live.whenOnline("phone", 5_000)).toBe(true);
    expect(await live.whenOnline("tablet", 1)).toBe(false);
});

test("reconnected answers the peer's next socket, never the one the caller already has, and gives up at its deadline or an abort", async () => {
    const live = hub();
    const [first, second] = [fakePeer(), fakePeer()];
    live.attach("laptop", first.connection);
    const waiting = live.reconnected("laptop", first.client, 60_000);
    live.attach("laptop", second.connection);
    expect(await waiting).toBe(second.client);
    // Already holding a socket other than the caller's: answered at once.
    expect(await live.reconnected("laptop", first.client, 60_000)).toBe(second.client);

    expect(await live.reconnected("laptop", second.client, 1)).toBeUndefined();
    const stop = new AbortController();
    const abandoned = live.reconnected("laptop", second.client, 60_000, stop.signal);
    stop.abort();
    expect(await abandoned).toBeUndefined();
});
