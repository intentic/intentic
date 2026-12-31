import { mkdtempSync, rmSync } from "node:fs";
import { contextAs } from "../app-env.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { portsContract } from "@intentic/sandbox-contract/contracts/ports.contract";
import { SyncPortsListSchema } from "@intentic/sandbox-contract/schemas/bridge-heads";
import { portUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { portSlotsFromToken, sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { workspacePaths } from "../workspace/workspace.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { testConfig } from "../env.config.testing.js";
import { errorCode, proven, routesClient } from "../harness/route-client.testing.js";
import { authSliceFake } from "../auth/auth-slice.testing.js";
import { fakeServiceProcesses } from "../processes/processes-slice.testing.js";
import { handJobOver } from "../agent/tools/jobs/background-jobs.js";
import { openJobNow } from "../agent/tools/jobs/background-jobs.testing.js";
import { portClaims } from "../agent/tools/jobs/port-owners.js";
import { createPortForwards } from "./port-forwards.js";
import { marksOf, seenOf, unambiguousListeners, vetEndpoint } from "./port-vet.js";
import { createPortsRoutes } from "./ports.routes.js";
import type { ListeningPort } from "./port-scan.js";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import type { ProvenCaller } from "../auth/auth.js";
import { PREVIEW_PASS_PATH } from "../auth/previews/preview-guard.js";
import { memoryPreviewGuards, memoryPreviewGuardStore } from "../auth/previews/preview-guard.testing.js";
import { personActor, toolActor } from "../auth/actor.js";

// The ports routes over PortsRoutesDeps; anything the routes can reach is in `deps` below, compiler-checked. Middleware
// (auth, CORS, boot gate) is the app's and is tested there.

type PortsRoutesDeps = Parameters<typeof createPortsRoutes>[0];

const listening = (port: number, more: Partial<ListeningPort> = {}): ListeningPort => ({ port, host: "127.0.0.1", forwardable: true, ...more });

const SLOT = portSlotsFromToken("tok")[0]!;

// Zone plus connect token gives this sandbox a public hostname, which makes a forward resolvable.
const routedConfig = { ...testConfig, zone: "example.com", connectToken: "tok" };

const portsDeps = (overrides: Partial<PortsRoutesDeps> = {}): PortsRoutesDeps => ({
    config: routedConfig,
    workspace: workspacePaths(WORKSPACE_ROOT),
    portForwards: createPortForwards(portSlotsFromToken("tok"), async () => "http"),
    scanPorts: async () => [],
    // No tunnel to one of the owner's computers is open, so no port is that computer's own.
    deviceTunnels: { ports: () => new Set<number>() } as unknown as PortsRoutesDeps["deviceTunnels"],
    // Nothing installed here, so every listener is named from its own command and session alone.
    files: { read: async () => undefined },
    capabilities: { list: async () => [] },
    serviceProcesses: fakeServiceProcesses(),
    // No conversation has left a job running here, so no port is claimed by one.
    // Loopback, as a suite's daemon is unless it says otherwise; the preview guard off until a test turns it on.
    auth: undefined,
    previewGuards: memoryPreviewGuards({ sandboxId: sandboxIdFromToken("tok"), zone: "example.com" }),
    // No runner enrolled, and no conversation runs on one, until a test says so.
    agents: { list: () => [], entry: () => undefined },
    runners: { list: async () => [] },
    runnerHub: { client: () => undefined, offline: (id: string) => `${id} is offline` },
    ...overrides,
});

// The routes as the bearer middleware hands them a caller: `identity` is who signed in, absent for a call nobody did.
const clientAs = (deps: PortsRoutesDeps, identity?: ProvenCaller): ContractRouterClient<typeof portsContract> => {
    const handler = new OpenAPIHandler(createPortsRoutes(deps));
    return createORPCClient(
        new OpenAPILink(portsContract, {
            url: "http://sandbox",
            fetch: async (request) => {
                const url = new URL(request.url);
                const asked = { headers: request.headers, method: request.method, url: url.pathname + url.search };
                const { response } = await handler.handle(request, { context: contextAs(identity === undefined ? toolActor("loopback") : personActor(identity), asked) });
                return response ?? new Response("no matching procedure", { status: 404 });
            },
        }),
    );
};

const ID = sandboxIdFromToken("tok")!;
const PANEL_URL = `https://preview-web-${ID}.example.com/app?x=1#top`;
const PORT_URL = portUrl(SLOT, "example.com", ID)!;

describe("the preview guard's routes", () => {
    test("previews are open to anyone with the address until the owner says otherwise", async () => {
        const client = clientAs(portsDeps(), proven("ada@example.com", "viewer"));
        expect(await client.previewGuard()).toEqual({ scope: "off" });
        expect(await client.previewPass({ url: PANEL_URL })).toEqual({ url: PANEL_URL });
    });

    test("only someone signed in who runs people and access changes it", async () => {
        const store = memoryPreviewGuardStore();
        const previewGuards = memoryPreviewGuards({ store, sandboxId: ID, zone: "example.com" });
        expect(await errorCode(clientAs(portsDeps({ previewGuards })).setPreviewGuard({ scope: "all" }))).toBe("FORBIDDEN");
        // The fake's authorizer refuses everyone it was not told to admit.
        const refused = portsDeps({ previewGuards, auth: authSliceFake({ auth: {} }, undefined).auth });
        expect(await errorCode(clientAs(refused).setPreviewGuard({ scope: "all" }))).toBe("FORBIDDEN");
        const as = (caller: ReturnType<typeof proven>) => portsDeps({ previewGuards, auth: authSliceFake({ auth: { authorize: async () => caller } }, undefined).auth });
        expect(await errorCode(clientAs(as(proven("cy@example.com", "collaborator"))).setPreviewGuard({ scope: "all" }))).toBe("FORBIDDEN");
        expect(await store.scope()).toBe("off");
        expect(await clientAs(as(proven("owner@example.com", "owner"))).setPreviewGuard({ scope: "panels" })).toEqual({ scope: "panels" });
        expect(await clientAs(as(proven("max@example.com", "maintainer"))).setPreviewGuard({ scope: "all" })).toEqual({ scope: "all" });
        const lead = { ...proven("lee@example.com", "collaborator"), manages: ["people" as const] };
        expect(await clientAs(as(lead)).setPreviewGuard({ scope: "panels" })).toEqual({ scope: "panels" });
        expect(await store.scope()).toBe("panels");
    });

    test("a member's pass for a covered preview is a one-time link on that preview's own host", async () => {
        const previewGuards = memoryPreviewGuards({ store: memoryPreviewGuardStore("panels"), sandboxId: ID, zone: "example.com" });
        const client = clientAs(portsDeps({ previewGuards }), proven("ada@example.com", "viewer"));
        const { url } = await client.previewPass({ url: PANEL_URL });
        const link = new URL(url);
        expect(`${link.origin}${link.pathname}`).toBe(`https://preview-web-${ID}.example.com${PREVIEW_PASS_PATH}`);
        expect(link.searchParams.get("to")).toBe("/app?x=1");
        expect(link.hash).toBe("#top");
        expect(previewGuards.redeem(link.searchParams.get("ticket") ?? "", link.hostname)).toBe("ada@example.com");
        // Forwarded ports are left out at `panels`, so their address comes back as it was.
        expect(await client.previewPass({ url: PORT_URL })).toEqual({ url: PORT_URL });
    });

    test("never a ticket for an address that is not this sandbox's, nor for nobody", async () => {
        const previewGuards = memoryPreviewGuards({ store: memoryPreviewGuardStore("all"), sandboxId: ID, zone: "example.com" });
        const client = clientAs(portsDeps({ previewGuards }), proven("ada@example.com", "viewer"));
        for (const foreign of [`https://preview-web-${ID}.evil.example/`, `http://preview-web-${ID}.example.com/`, "https://example.com/", "not a url"]) {
            expect(await errorCode(client.previewPass({ url: foreign }))).toBe("BAD_REQUEST");
        }
        expect(await errorCode(clientAs(portsDeps({ previewGuards })).previewPass({ url: PANEL_URL }))).toBe("FORBIDDEN");
    });
});

const clientOf = (overrides: Partial<PortsRoutesDeps> = {}) => routesClient(portsContract, createPortsRoutes(portsDeps(overrides)));

test("ports.list names every listener but the daemon's own and a device tunnel's, which mirrored back would loop", async () => {
    const vite = listening(3000, { pid: 7, command: "vite", cwd: `${WORKSPACE_ROOT}/app` });
    const portForwards = createPortForwards(portSlotsFromToken("tok"), async () => "http");
    const client = clientOf({
        portForwards,
        scanPorts: async () => [listening(22), vite, listening(5432), listening(8787)],
        deviceTunnels: { ports: () => new Set([5432]) } as unknown as PortsRoutesDeps["deviceTunnels"],
    });
    const row = {
        ...vite,
        forwarded: false,
        title: "Vite dev server",
        purpose: "Running in app, outside any terminal this app can show.",
        origin: "unknown" as const,
        kind: "workspace" as const,
    };
    expect(await client.list()).toEqual({ ports: [row] });
    await portForwards.forward(3000, "127.0.0.1");
    expect(await client.list()).toEqual({ ports: [{ ...row, forwarded: true, previewUrl: PORT_URL }] });
});

test("ports.forward maps a listener onto a slot until it is unforwarded, and refuses a dead port", async () => {
    const client = clientOf({ scanPorts: async () => [listening(3000, { socket: "live" })] });
    expect(await client.forward({ port: 3000 })).toEqual({ previewUrl: PORT_URL });
    expect(await errorCode(client.forward({ port: 4000 }))).toBe("NOT_FOUND");
    expect(await client.unforward({ port: 3000 })).toEqual({ ok: true });
    expect((await client.list()).ports[0]).toMatchObject({ port: 3000, forwarded: false });
    // A loopback sandbox (no zone or token) maps the slot but has no address to give.
    expect(await clientOf({ config: testConfig, scanPorts: async () => [listening(3000, { socket: "live" })] }).forward({ port: 3000 })).toEqual({});
});

test("a missing socket identity or a conflicting listener cannot receive the preview", async () => {
    const first = listening(3000, { pid: 1, socket: "one" });
    const second = listening(3000, { pid: 2, socket: "two" });
    for (const listeners of [[listening(3000)], [first, second]]) {
        const client = clientOf({ scanPorts: async () => listeners });
        expect(await errorCode(client.forward({ port: 3000 }))).toBe("BAD_REQUEST");
    }
});

test("a runner's localhost forward follows both sockets of the same process", () => {
    const v4 = listening(3000, { pid: 7, socket: "a" });
    const v6 = listening(3000, { pid: 7, socket: "b", host: "::1" });
    const vet = (...rows: ListeningPort[]) => vetEndpoint(3000, rows, new Set(), new Set(), "runner");
    const first = vet(v4, v6);
    expect(first.socket).toBe("a,b");
    expect(vet(v6, v4)).toEqual(first);
    expect(vet(v4, { ...v6, socket: "c" }).socket).not.toBe(first.socket);
    expect(vet(v4, { ...v6, pid: 8 }).refused).toContain("Conflicting");
    expect(vet(v4, listening(3000, { pid: 7, host: "::1" })).refused).toContain("identified");
});

test("the sockets of one server are one destination: a process with several, SO_REUSEPORT workers, Docker's proxy per address family", () => {
    const vet = (dial: "local" | "runner", ...rows: ListeningPort[]) => vetEndpoint(3000, rows, new Set(), new Set(), dial);
    const worker = (pid: number, cwd = "/work/app") => listening(3000, { pid, socket: `worker-${pid}`, command: "bun serve.ts", cwd });
    expect(vet("local", worker(7), worker(8)).socket).toBe("worker-7,worker-8");
    expect(unambiguousListeners([worker(7), worker(8)])).toHaveLength(2);
    expect(unambiguousListeners([worker(7), { ...worker(7), socket: "its second" }])).toHaveLength(2);
    expect(vet("local", worker(7), worker(8, "/work/other")).refused).toContain("Conflicting");
    expect(unambiguousListeners([worker(7), worker(8, "/work/other")])).toEqual([]);
    const proxy = (pid: number, bind: string, inside: number, host: ListeningPort["host"]) =>
        listening(3000, {
            pid,
            host,
            socket: `proxy-${pid}`,
            cwd: "/",
            command: `/usr/bin/docker-proxy -proto tcp -host-ip ${bind} -host-port 3000 -container-ip 172.17.0.2 -container-port ${inside}`,
        });
    expect(vet("runner", proxy(7, "0.0.0.0", 80, "127.0.0.1"), proxy(8, "::", 80, "::1")).socket).toBe("proxy-7,proxy-8");
    expect(vet("runner", proxy(7, "0.0.0.0", 80, "127.0.0.1"), proxy(8, "::", 81, "::1")).refused).toContain("Conflicting");
});

test("a forward made before is told its server is back, gone for now, or not to be served", () => {
    const see = (...rows: ListeningPort[]) => seenOf(vetEndpoint(3000, rows, new Set(), new Set()));
    const marks = (row: Partial<ListeningPort>) => marksOf({ cwd: "/work/app", ...row });
    const shared = (a: Partial<ListeningPort>, b: Partial<ListeningPort>): number => marks(a).filter((mark) => marks(b).includes(mark)).length;
    const vite = { command: "vite --port 3000 --token hunter2", session: "web-1" };
    expect(JSON.stringify(marks(vite))).not.toContain("hunter2");
    // The same command from another terminal, and the same terminal with another flag or a title of its own.
    expect(shared(vite, { ...vite, session: "web-2" })).toBe(1);
    expect(shared(vite, { ...vite, command: "next-server (v16.0.1)" })).toBe(1);
    expect(shared(vite, { command: "postgres", session: "web-2" })).toBe(0);
    expect(shared(vite, { ...vite, cwd: "/work/other" })).toBe(0);
    // Containers share the engine's terminal and folder, and are told apart by what each publishes.
    const container = (ip: string) => ({ command: `docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 3000 -container-ip ${ip} -container-port 80`, session: "panel-docker" });
    expect(shared(container("172.17.0.2"), container("172.17.0.2"))).toBe(1);
    expect(shared(container("172.17.0.2"), container("172.17.0.3"))).toBe(0);
    const live = listening(3000, { pid: 7, socket: "one", cwd: "/work/app", ...vite });
    expect(see(live)).toEqual({ socket: "one", marks: marks(vite), host: "127.0.0.1" });
    expect(see()).toBe("absent");
    // A runner that is away.
    expect(seenOf(undefined)).toBe("absent");
    expect(see(listening(3000, { pid: 9, socket: "two", command: "chrome --remote-debugging-port=3000" }))).toBe("refused");
});

// The daemon's own listeners, the loopback one included (it answers the whole API with no sign-in); and a DevTools port,
// which is the whole browser: anyone who reaches it reads every cookie and drives every tab of whichever account that
// Chromium is signed into, with no credential asked. Forwarding is what makes a port public.
test.each([
    ["the daemon's port", listening(routedConfig.sandbox.port)],
    ["the preview port", listening(routedConfig.preview.port)],
    ["the loopback listener", listening(routedConfig.local.port)],
    ["sshd", listening(22)],
    [
        "a Chromium's DevTools port",
        listening(41_234, { command: "/opt/chromium/chrome --user-data-dir=/work/.intentic/local/browser/identity --remote-debugging-port=41234" }),
    ],
    // The same flag on a browser a repo's own test runner started still opens the same door.
    ["a renamed browser's DevTools port", listening(41_235, { command: "./my-browser --remote-debugging-port=41235", cwd: `${WORKSPACE_ROOT}/app` })],
    ["a loopback alias nothing can dial", listening(9500, { forwardable: false })],
])("ports.forward never gives %s an address", async (_name, listener) => {
    const portForwards = createPortForwards(portSlotsFromToken("tok"), async () => "http");
    const client = clientOf({ portForwards, scanPorts: async () => [listener] });
    expect(await errorCode(client.forward({ port: listener.port }))).toBe("BAD_REQUEST");
    expect(portForwards.slotOf(listener.port)).toBeUndefined();
});

// What the runner is asked first, and what it refuses, is runners/live's; here, whose port the slot carries.
test("ports.forward with a runner maps the runner's port, not this sandbox's of the same number, and unforward frees it", async () => {
    const portForwards = createPortForwards(portSlotsFromToken("tok"), async () => "http");
    const client = clientOf({
        portForwards,
        // A conversation runs on r1; this daemon signs nobody in, so the owner's own tools may read it.
        agents: { list: () => [{ id: "c1", runner: "r1" }], entry: () => undefined },
        runners: { list: async () => [{ id: "r1" }] },
        runnerHub: { client: () => ({ vetPort: async () => ({ socket: "test" }) }), offline: (id: string) => `${id} is offline` },
    });
    expect(await client.forward({ port: 5173, runner: "r1" })).toEqual({ previewUrl: PORT_URL });
    expect(portForwards.targetOf(SLOT)).toMatchObject({ port: 5173, runner: "r1" });
    expect(portForwards.slotOf(5173)).toBeUndefined();
    // Unforwarding this sandbox's own port of that number leaves it.
    await client.unforward({ port: 5173 });
    expect(portForwards.slotOfRunner("r1", 5173)).toBe(SLOT);
    await client.unforward({ port: 5173, runner: "r1" });
    expect(portForwards.slotOfRunner("r1", 5173)).toBeUndefined();
});

// Preview offers a server an agent left running for the person by its job's own name, and stops it through the job; and
// whose server holds a port is answered by the job in the listener's tmux session, else by the conversation whose shell
// that session is.
test("ports.list names the job left on a port, and the conversation behind every agent's port", async () => {
    const conversations = memoryFleet().conversations;
    // A tmp of its own: a restart's sweep in another file ends every job dir it finds that never ran.
    const tmp = mkdtempSync(join(tmpdir(), "ports-routes-test-"));
    const jobIn = (conversationId: string, session: string, description: string) => {
        const job = openJobNow({ conversationId, profile: {}, conversations, tmp }, { command: "pnpm dev", session, description });
        if (job === undefined) {
            throw new Error("the job dir could not be minted");
        }
        return job;
    };
    try {
        const served = jobIn("conv-served", "agent-served", "Start the app's dev server");
        handJobOver(conversations, served, [4173, 7878]);
        const scratch = jobIn("conv-scratch", "agent-scratch1", "Scratch game server");
        const client = clientOf({
            claimsOf: async (listeners) =>
                (
                    await portClaims(
                        conversations,
                        listeners,
                        (session) => (session === "agent-shell22" ? "conv-shell" : undefined),
                        async () => `bash\0${join(served.dir, "runner")}\0`,
                    )
                ).claims,
            scanPorts: async () => [
                listening(4173, { pane: 234, session: "agent-served" }),
                listening(7878, { session: "agent-scratch1" }),
                listening(9000, { session: "agent-shell22" }),
                listening(3000, { session: "web-1" }),
            ],
        });
        const servedJob = { conversationId: "conv-served", jobId: served.id, label: "Start the app's dev server" };
        expect((await client.list()).ports.map(({ port, job, owner }) => ({ port, job, owner }))).toEqual([
            { port: 4173, job: servedJob, owner: servedJob },
            { port: 7878, job: undefined, owner: { conversationId: "conv-scratch", jobId: scratch.id, label: "Scratch game server" } },
            { port: 9000, job: undefined, owner: { conversationId: "conv-shell" } },
            { port: 3000, job: undefined, owner: undefined },
        ]);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

// The git bridge's advertisement (git/remote/bridge-heads.ts) rides the list only to a desktop-sync caller, which the
// auth middleware has already let in by its `x-intentic-sync` token.
test("only a desktop-sync caller gets every repository's branch and tip beside the ports", async () => {
    const heads = [
        { repo: "intentic", branch: "main", tip: "a".repeat(40) },
        { repo: "unborn", branch: "main" },
    ];
    const listAs = async (headers: Record<string, string>, files: "sync" | "mirror" = "sync") => {
        const handler = new OpenAPIHandler(createPortsRoutes(portsDeps({ bridgeHeads: { list: async () => heads } })));
        const request = new Request("http://sandbox/ports", { headers });
        const actor = { ...toolActor("computer"), files };
        const { response } = await handler.handle(request, { context: { headers: request.headers, method: "GET", url: "/ports", actor } });
        return SyncPortsListSchema.parse(await response?.json());
    };
    expect(await listAs({ "x-intentic-sync": "ist_tok" })).toEqual({ ports: [], bridgeHeads: heads });
    expect(await listAs({})).toEqual({ ports: [] });
    // One paired for ports alone holds no repository of this sandbox's.
    expect(await listAs({ "x-intentic-sync": "ist_tok" }, "mirror")).toEqual({ ports: [] });
});
