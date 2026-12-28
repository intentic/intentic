import type { deviceContract } from "@intentic/sandbox-contract/contracts/device.contract";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { RPCLink } from "@orpc/client/websocket";
import { RPCHandler } from "@orpc/server/websocket";
import { createHostRouter } from "./router.js";
import { grantWith } from "./device-testing.js";

// Both ends of the socket, over a real oRPC handler and link built from the same `deviceContract`, so a
// procedure renamed or a schema tightened on one side fails here rather than on somebody's laptop.
// Integration: `describe` asks this computer itself (`docker info` among others), which took 24 s on a busy CI runner
// (2026-12-28) and a unit test's budget is only for noticing a hang.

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
const connectedPair = (initial: DeviceScopes = grantWith("agent"), sandboxUrl = "https://sandbox.example.dev") => {
    const machineSocket = new FakeSocket();
    const daemonSocket = new FakeSocket();
    machineSocket.peer = daemonSocket;
    daemonSocket.peer = machineSocket;

    let live = initial;
    const logged: string[] = [];
    const handler = new RPCHandler(
        createHostRouter({
            sandboxUrl,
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

test("the daemon can ask a machine what it is, unless its commands are switched off", async () => {
    // Schema-checked at both ends: a missing field fails the contract's output parse.
    expect((await connectedPair().client.describe()).roots.length).toBeGreaterThan(0);
    // FORBIDDEN is the one refusal the sandbox reads as the "Run commands" switch rather than an agent without the call.
    await expect(connectedPair(grantWith("agent", { shell: "off" })).client.report()).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a pushed grant holds from the very next call, every switch it leaves out off", async () => {
    const { client, scopesNow } = connectedPair();
    expect(await client.setScopes({ shell: "off", write: "off", screen: "on", control: "off" })).toEqual({ ok: true });
    expect(scopesNow()).toEqual(grantWith(["screen"]));
    const response = (await client.mcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "run_command", arguments: { command: "echo hi" } },
    })) as { result: { content: { text: string }[]; isError: boolean } };
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0]?.text).toMatch(/Run commands.*switched off/);
});

// Tolerance (below) is for switches that did not exist when this agent was built, not for values it has no meaning for.
test("a switch this agent knows, set to a value it does not, is refused before it reaches the machine", async () => {
    const { client, scopesNow } = connectedPair();
    await expect(client.setScopes({ shell: "maybe", write: "off", screen: "on", control: "off" } as unknown as DeviceScopes)).rejects.toThrow();
    expect(scopesNow()).toEqual(grantWith("agent"));
});

// A newer sandbox's grant carries switches this agent has never heard of. Refused, the link dropped and the sandbox
// redialled it forever; accepted with them off, the link stays up and enforces everything it knows.
test("a grant carrying a switch this agent does not know is taken, with that switch off, and said once", async () => {
    const { client, logged, scopesNow } = connectedPair();
    // The card's `platform` has always ridden along, and is no switch anybody added.
    const pushed = { shell: "off", write: "off", screen: "on", control: "off", network: "on", platform: "linux" } as const;
    expect(await client.setScopes(pushed)).toEqual({ ok: true });
    expect(scopesNow()).toEqual(grantWith(["screen"]));
    await client.setScopes(pushed);
    expect(logged.filter((line) => line.includes("does not know"))).toEqual([
        "https://sandbox.example.dev: the permissions it pushed include network, which this agent does not know; they stay off here until the agent is updated.",
    ]);
});

// A field that belongs to another op is refused rather than carried out without it: a rollback's version on an update
// would otherwise run a plain update.
test.each<[DeviceSandboxFlow, string]>([
    [{ op: "update", slug: "work", to: "1.4.1" }, '"to" names a version to go back to, which only a rollback takes, not update.'],
    [{ op: "start", slug: "work", egress: { profile: "open", allow: [] } }, "belong to set-egress, not start"],
    [{ op: "set-egress", slug: "work" }, "`egress` is required"],
    [{ op: "set-shape", slug: "work" }, "`shape` and `when` are both required"],
])("the flow %j is refused before anything runs", async (flow, refusal) => {
    const { client } = connectedPair();
    const drain = async (): Promise<void> => {
        for await (const frame of await client.runSandboxFlow(flow)) {
            throw new Error(`it ran: ${JSON.stringify(frame)}`);
        }
    };
    await expect(drain()).rejects.toThrow(refusal);
});

// People's remote access, the sandbox's hearing and its cameras (remote/remote.ts), each behind its own switch.
test("remoteStart is refused as FORBIDDEN with all of its switches off, and for a media key of the wrong length", async () => {
    const start = { device: "rog", uplinkToken: "secret-token", mediaKey: "k".repeat(43) };
    await expect(connectedPair().client.remoteStart(start)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { client } = connectedPair(grantWith("agent", { remoteTerminal: "on" }));
    await expect(client.remoteStart({ ...start, mediaKey: "too-short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
});

// What the sandboxes on this computer share (sandbox-rounds/room-ledger/), over the link as a sandbox's gate and phone
// line ask it: each link one entry, whatever the call says of itself.
test("two sandboxes' gates share one ledger over their links: the last room is one's, and a phone is one's at a time", async () => {
    const first = connectedPair(grantWith("agent"), "https://sandbox-one.example.dev").client;
    const second = connectedPair(grantWith("agent"), "https://sandbox-two.example.dev").client;
    const GIB = 1024 ** 3;
    const ask = { pool: "link-test-pool-0001", totalBytes: 40 * GIB, heldBytes: 0, waitingBytes: 0 };
    const claim = { bytes: 5 * GIB, needBytes: 6 * GIB, availableBytes: 10 * GIB, tookBytes: 0, person: false };
    expect(await first.roomLedger({ ...ask, boot: "boot-of-one", seq: 1, claim })).toMatchObject({ granted: true, heldBytes: 0 });
    // The second link naming the first one's boot is still the second sandbox: the link says who asks.
    expect(await second.roomLedger({ ...ask, boot: "boot-of-one", seq: 2, claim })).toMatchObject({ granted: false, heldBytes: 5 * GIB });
    // A field this computer's daemon does not know is refused, and the sandbox judges without the ledger.
    await expect(second.roomLedger({ ...ask, boot: "boot-of-two", seq: 3, extra: 1 } as typeof ask & { boot: string; seq: number })).rejects.toThrow();
    expect(await first.phoneLease({ op: "take", serial: "LINK-TEST", busyMs: 1_000 })).toEqual({ lent: true });
    expect(await second.phoneLease({ op: "take", serial: "LINK-TEST", busyMs: 1_000 })).toMatchObject({ lent: false, ahead: 0 });
    await first.phoneLease({ op: "release", serial: "LINK-TEST" });
    expect(await second.phoneLease({ op: "take", serial: "LINK-TEST", busyMs: 1_000 })).toEqual({ lent: true });
});
