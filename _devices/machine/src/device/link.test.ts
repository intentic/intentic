import type { deviceContract } from "@intentic/sandbox-contract/contracts/device.contract";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { createORPCClient, ORPCError } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { RPCLink } from "@orpc/client/websocket";
import { RPCHandler } from "@orpc/server/websocket";
import { createHostRouter } from "./router.js";
import { grantWith } from "./device-testing.js";

// Both ends of the socket, over a real oRPC handler and link built from the same `deviceContract`, so a
// procedure renamed or a schema tightened on one side fails here rather than on somebody's laptop.

// A pair of sockets wired to each other. Enough of the WebSocket surface for both adapters: the handler wants
// addEventListener + send, the link also wants removeEventListener + readyState.
class FakeSocket {
    readyState = 1;
    peer!: FakeSocket;
    private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

    addEventListener(type: string, fn: (event: never) => void): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(fn as (event: unknown) => void);
        this.listeners.set(type, set);
    }
    removeEventListener(type: string, fn: (event: never) => void): void {
        this.listeners.get(type)?.delete(fn as (event: unknown) => void);
    }
    send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        // A microtask hop, so a call is never answered synchronously inside its own send.
        queueMicrotask(() => this.peer.emit("message", { data }));
    }
    close(): void {
        this.readyState = 3;
        this.emit("close", { code: 1000 });
        this.peer.emit("close", { code: 1000 });
    }
    emit(type: string, event: unknown): void {
        for (const fn of this.listeners.get(type) ?? []) {
            fn(event);
        }
    }
}

// The whole wiring: machine hosts the contract, "daemon" holds the client, over one socket, as in production.
const connectedPair = (initial: DeviceScopes = grantWith("agent")) => {
    const machineSocket = new FakeSocket();
    const daemonSocket = new FakeSocket();
    machineSocket.peer = daemonSocket;
    daemonSocket.peer = machineSocket;

    let live = initial;
    const logged: string[] = [];
    const handler = new RPCHandler(
        createHostRouter({
            sandboxUrl: "https://sandbox.example.dev",
            scopes: () => live,
            setScopes: (next) => {
                live = next;
            },
            log: (message) => void logged.push(message),
        }),
    );
    handler.upgrade(machineSocket as unknown as WebSocket);
    const client: ContractRouterClient<typeof deviceContract> = createORPCClient(new RPCLink({ websocket: daemonSocket as unknown as WebSocket }));
    return { client, logged, scopesNow: () => live };
};

test("the daemon can ask a machine what it is", async () => {
    const { client } = connectedPair();
    const facts = await client.describe();
    // Schema-checked at both ends: a missing field would fail the contract's output parse, not surface as
    // undefined three layers later.
    expect(facts.shell).toBeTypeOf("string");
    expect(facts.home).toBeTypeOf("string");
    expect(facts.roots.length).toBeGreaterThan(0);
});

// FORBIDDEN is the one refusal the sandbox reads as the "Run commands" switch rather than an agent without the call.
test("a machine with commands switched off refuses to describe itself, as FORBIDDEN", async () => {
    const { client } = connectedPair(grantWith("agent", { shell: "off" }));
    const refusal: unknown = await client.report().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ORPCError);
    expect((refusal as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
});

test("a pushed grant takes effect on the machine", async () => {
    const { client, scopesNow } = connectedPair();
    expect(await client.setScopes({ shell: "off", write: "off", screen: "on", control: "off" })).toEqual({ ok: true });
    // The schema fills every switch the push left out, and each one it fills is off.
    expect(scopesNow()).toEqual(grantWith(["screen"]));
});

test("a grant that does not satisfy the contract is refused before it reaches the machine", async () => {
    const { client, scopesNow } = connectedPair();
    // The whole reason for a typed link: a caller cannot push a scope value the machine has no meaning for.
    await expect(client.setScopes({ shell: "maybe", write: "off", screen: "on", control: "off" } as unknown as DeviceScopes)).rejects.toThrow();
    expect(scopesNow()).toEqual(grantWith("agent"));
});

// A newer sandbox's grant carries switches this agent has never heard of. Refused, the link dropped and the sandbox
// redialled it forever; accepted with them off, the link stays up and enforces everything it knows.
test("a grant carrying a switch this agent does not know is taken, with that switch off, and said once", async () => {
    const { client, logged, scopesNow } = connectedPair();
    const pushed = { shell: "off", write: "off", screen: "on", control: "off", network: "on" } as const;
    expect(await client.setScopes(pushed)).toEqual({ ok: true });
    expect(scopesNow()).toEqual(grantWith(["screen"]));
    await client.setScopes(pushed);
    expect(logged.filter((line) => line.includes("does not know"))).toEqual([
        "https://sandbox.example.dev: the permissions it pushed include network, which this agent does not know; they stay off here until the agent is updated.",
    ]);
});

// `to` is a rollback's alone; an update carrying one is refused rather than run as a plain update.
test("a flow carrying a rollback's version for any other op is refused before anything runs", async () => {
    const { client } = connectedPair();
    const frames: unknown[] = [];
    const drain = async (): Promise<void> => {
        for await (const frame of await client.runSandboxFlow({ op: "update", slug: "work", to: "1.4.1" })) {
            frames.push(frame);
        }
    };
    await expect(drain()).rejects.toThrow('"to" names a version to go back to, which only a rollback takes, not update.');
    expect(frames).toEqual([]);
});

// (2026-10-27) The egress fields are set-egress's alone, and set-egress is refused without its policy.
test("a flow carrying an egress policy for any other op, or a set-egress without one, is refused before anything runs", async () => {
    const { client } = connectedPair();
    const drain = async (flow: Parameters<typeof client.runSandboxFlow>[0]): Promise<void> => {
        for await (const frame of await client.runSandboxFlow(flow)) {
            expect(frame).toBeUndefined();
        }
    };
    await expect(drain({ op: "start", slug: "work", egress: { profile: "open", allow: [] } })).rejects.toThrow("belong to set-egress, not start");
    await expect(drain({ op: "set-egress", slug: "work" })).rejects.toThrow("`egress` is required");
});

test("an MCP message rides the one opaque procedure and comes back answered", async () => {
    const { client } = connectedPair();
    const response = (await client.mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string }[] } };
    expect(response.result.tools.map((tool) => tool.name)).toContain("run_command");
});

test("the grant the machine enforces is the one it was last pushed, on the very next call", async () => {
    const { client } = connectedPair();
    await client.setScopes({ shell: "off", write: "off", screen: "off", control: "off" });
    const response = (await client.mcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "run_command", arguments: { command: "echo hi" } },
    })) as { result: { content: { text: string }[]; isError: boolean } };
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0]?.text).toMatch(/Run commands.*switched off/);
});

test("concurrent calls do not cross: the link owns correlation now", async () => {
    const { client } = connectedPair();
    const [first, second, third] = await Promise.all([
        client.mcp({ jsonrpc: "2.0", id: 1, method: "ping" }),
        client.describe(),
        client.mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    ]);
    // Same JSON-RPC id on two different MCP calls, in flight together: the link owns correlation, not a hand-rolled
    // remap in the daemon's hub.
    expect((first as { result: unknown }).result).toEqual({});
    expect((second as { shell: string }).shell).toBeTypeOf("string");
    expect((third as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(0);
});

// The MCP notification path: nothing to answer, so the procedure resolves with nothing.
test("a notification round-trips as an empty answer rather than an error", async () => {
    const { client } = connectedPair();
    expect(await client.mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
});

// People's remote access, behind the link's own three switches (remote/remote.ts), the sandbox's hearing behind its two
// and its cameras behind one: with all six off the call is refused over the wire as FORBIDDEN, the code the sandbox
// reads as switches, naming each, before remoted is looked for.
test("remoteStart with every people, hearing and camera switch off is refused as FORBIDDEN, naming the six switches", async () => {
    const { client } = connectedPair(grantWith("agent", { screen: "on", control: "on", shell: "on" }));
    const started = client.remoteStart({ device: "rog", uplinkToken: "secret-token", mediaKey: "k".repeat(43) });
    await expect(started).rejects.toBeInstanceOf(ORPCError);
    await expect(started).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
            'Refused: "Let people see the screen", "Let people use the mouse and keyboard", "Let people open terminals", "Hear what this computer plays", "Hear its microphone" and "See through its cameras" are all switched off for this device. Turn one on in its capability card to let people reach it or the sandbox hear it or see through its cameras.',
    });
});

test("remoteStart with a media key that is not 32 bytes of base64url is refused before it reaches the machine", async () => {
    const { client } = connectedPair(grantWith("agent", { remoteTerminal: "on" }));
    await expect(client.remoteStart({ device: "rog", uplinkToken: "secret-token", mediaKey: "too-short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
});

// On Windows the answer also carries the machine's memory and crash readings (router.ts); `ok` is what every side says.
test("ping answers, which is what the daemon's heartbeat rides on", async () => {
    const { client } = connectedPair();
    expect(await client.ping()).toMatchObject({ ok: true });
});
