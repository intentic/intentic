import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { dirname } from "node:path";
import type {
    CredentialEntry,
    McpAddInput,
    McpServer,
    MigrationV1StatusOutput,
    OpenCodeClient,
    OpenCodeEvent,
    PermissionReplyInput,
} from "@opencode/client";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { CommandGuard } from "../../guard/command-guard.js";
import { DAEMON_OWNER, WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { createOpenCodeService, type OpenCodeService } from "./opencode.js";
import { type OpenCodeConfig, type OpenCodeGeminiConfig, SERVER_PERMISSIONS } from "./opencode-config.js";
import type { SessionJudge } from "./opencode-permissions.js";
import { BUILTIN_SKILLS_ROOT } from "../../store/loaded-skills.js";
import type { McpRemoteConfig, OpenCodeMcpServer } from "./opencode-mcp.js";
import type { ServeRequest, SpawnServer } from "./opencode-serve.js";
import type { OpenCodeRouteEntry } from "./hosted/opencode-routes.js";
import { SEED_XAI_MODELS } from "./xai-models.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { eventSubscription } from "./testing/opencode-events.testing.js";

// The service's lifecycle against a stand-in `opencode serve`: the spawn and the client are fakes, so
// nothing here starts a process or reaches a socket. A real child under the service is opencode-serve.integration.test.ts.

// The service's data root: never created, since the spawn is a fake and the catalog file boot looks for is absent.
const XDG = "/nonexistent/opencode-env/xdg";

type ServiceOptions = NonNullable<Parameters<typeof createOpenCodeService>[1]>;
type GeminiModels = Awaited<ReturnType<OpenCodeGeminiConfig["models"]>>;
type Mcp = OpenCodeClient["mcp"];

const CONNECTED: OpenCodeEvent = { id: "evt_connected", type: "server.connected", data: {} };

// A server's one event stream as the test drives it: it opens with `server.connected` unless held, then carries what the
// test pushes, until the test ends or breaks it or the service aborts it.
interface FakeStream {
    readonly subscribe: OpenCodeClient["event"]["subscribe"];
    readonly connect: () => void;
    readonly push: (event: OpenCodeEvent) => void;
    readonly end: () => void;
    readonly fail: (error: Error) => void;
    readonly aborted: () => boolean;
}

const fakeStream = (connects: boolean, opened: () => void): FakeStream => {
    const queue: OpenCodeEvent[] = connects ? [CONNECTED] : [];
    let finish: Error | "ended" | undefined;
    let wake: (() => void) | undefined;
    let signal: AbortSignal | undefined;
    const poke = (): void => {
        wake?.();
        wake = undefined;
    };
    return {
        subscribe: eventSubscription((options) => {
            signal = options?.signal;
            signal?.addEventListener("abort", poke);
            opened();
            return (async function* () {
                for (;;) {
                    if (signal?.aborted === true) {
                        return;
                    }
                    const next = queue.shift();
                    if (next !== undefined) {
                        yield next;
                        continue;
                    }
                    if (finish === "ended") {
                        return;
                    }
                    if (finish !== undefined) {
                        throw finish;
                    }
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                }
            })();
        }),
        connect: () => {
            queue.push(CONNECTED);
            poke();
        },
        push: (event) => {
            queue.push(event);
            poke();
        },
        end: () => {
            finish = "ended";
            poke();
        },
        fail: (error) => {
            finish = error;
            poke();
        },
        aborted: () => signal?.aborted === true,
    };
};

type McpCall =
    | { readonly call: "add"; readonly server: string; readonly directory: string | undefined; readonly config: McpAddInput["config"] }
    | { readonly call: "remove"; readonly server: string; readonly directory: string | undefined };

// What the service asks of one server's client; each call a test reads is recorded or mockable.
const fakeClient = (stream: FakeStream) => {
    const mcpCalls: McpCall[] = [];
    const replies: PermissionReplyInput[] = [];
    const replyWaiters: ((reply: PermissionReplyInput) => void)[] = [];
    const reply = jest.fn<OpenCodeClient["permission"]["reply"]>(async (input) => {
        replies.push(input);
        for (const waiter of replyWaiters.splice(0)) {
            waiter(input);
        }
    });
    const added = new Set<string>();
    const add = jest.fn<Mcp["add"]>(async (input) => {
        mcpCalls.push({ call: "add", server: input.server, directory: input.location?.directory, config: input.config });
        added.add(input.server);
    });
    const remove = jest.fn<Mcp["remove"]>(async (input) => {
        mcpCalls.push({ call: "remove", server: input.server, directory: input.location?.directory });
        added.delete(input.server);
    });
    // Every added server connects at once unless a test says otherwise.
    const list = jest.fn<Mcp["list"]>(async (input) => ({
        location: { directory: input?.location?.directory ?? "" },
        data: [...added].map((name): McpServer => ({ name, status: { status: "connected" } })),
    }));
    const get = jest.fn<OpenCodeClient["session"]["get"]>();
    const status = jest.fn<OpenCodeClient["migration"]["v1"]["status"]>(async (): Promise<MigrationV1StatusOutput> => ({ status: "completed" }));
    const credentials = jest.fn<OpenCodeClient["credential"]["list"]>(async () => []);
    const removeCredential = jest.fn<OpenCodeClient["credential"]["remove"]>(async () => {});
    const client = unstubbed<OpenCodeClient>("opencode client", {
        event: unstubbed<OpenCodeClient["event"]>("opencode client.event", { subscribe: stream.subscribe }),
        permission: unstubbed<OpenCodeClient["permission"]>("opencode client.permission", { reply }),
        mcp: unstubbed<Mcp>("opencode client.mcp", { add, remove, list }),
        session: unstubbed<OpenCodeClient["session"]>("opencode client.session", { get }),
        migration: { v1: { status } },
        credential: unstubbed<OpenCodeClient["credential"]>("opencode client.credential", { list: credentials, remove: removeCredential }),
    });
    return {
        client,
        stream,
        replies,
        // The next permission reply this client sends; armed before the ask is pushed.
        nextReply: (): Promise<PermissionReplyInput> => new Promise((resolve) => void replyWaiters.push(resolve)),
        mcpCalls,
        mcp: { add, remove, list },
        session: { get },
        migration: { status },
        credential: { list: credentials, remove: removeCredential },
    };
};

type FakeClient = ReturnType<typeof fakeClient>;

interface FakeServer {
    readonly request: ServeRequest;
    // The inline config the server was spawned with, as OpenCode would read it.
    readonly config: OpenCodeConfig;
    readonly url: string;
    readonly fake: FakeClient;
    // How often the service signalled it while it ran.
    closes: number;
    // The process ends by itself (an OOM kill).
    readonly exit: (summary: string) => void;
}

// SAFETY: the service writes OPENCODE_CONFIG_CONTENT as the JSON of the OpenCodeConfig it built (serverConfig).
const configOf = (request: ServeRequest): OpenCodeConfig => JSON.parse(request.env["OPENCODE_CONFIG_CONTENT"] ?? "") as OpenCodeConfig;

const services: OpenCodeService[] = [];

afterEach(async () => {
    jest.useRealTimers();
    await Promise.all(services.splice(0).map((service) => service.stop()));
});

type FakedOptions = Omit<ServiceOptions, "spawnServer" | "makeClient">;

// The real service over a fake spawn and client. Each spawn is one FakeServer; a signalled one is gone at once, so the
// service's exit wait never waits.
const runtime = (options: FakedOptions = {}) => {
    const servers: FakeServer[] = [];
    const opened: PromiseWithResolvers<void>[] = [];
    const openedAt = (index: number): PromiseWithResolvers<void> => (opened[index] ??= Promise.withResolvers<void>());
    // `deaf`: a server that outlives every signal, until the test ends it.
    const settings = { connects: true, deaf: false };
    const spawnServer = jest.fn<SpawnServer>(async (request) => {
        const index = servers.length;
        const exited = Promise.withResolvers<string>();
        let running = true;
        const exit = (summary: string): void => {
            running = false;
            exited.resolve(summary);
        };
        const stream = fakeStream(settings.connects, () => openedAt(index).resolve());
        const server: FakeServer = {
            request,
            config: configOf(request),
            url: `http://127.0.0.1:${String(4100 + index)}`,
            fake: fakeClient(stream),
            closes: 0,
            exit,
        };
        servers.push(server);
        return {
            url: server.url,
            headers: { authorization: `Basic server-${String(index)}` },
            running: () => running,
            exited: exited.promise,
            kill: (signal) => {
                if (running) {
                    server.closes += 1;
                    if (!settings.deaf) {
                        exit(`OpenCode's server exited (${signal}).`);
                    }
                }
            },
        };
    });
    const service = createOpenCodeService(XDG, {
        ...options,
        spawnServer,
        makeClient: ({ url, headers }) => {
            const server = servers.find((candidate) => candidate.url === url && headers["authorization"] === `Basic server-${String(servers.indexOf(candidate))}`);
            if (server === undefined) {
                throw new Error(`no stand-in server takes that credential on ${url}`);
            }
            return server.fake.client;
        },
    });
    services.push(service);
    const at = (index: number): FakeServer => {
        const server = servers[index];
        if (server === undefined) {
            throw new Error(`the service spawned ${String(servers.length)} servers, not ${String(index + 1)}`);
        }
        return server;
    };
    return {
        service,
        servers,
        spawnServer,
        settings,
        at,
        // Resolves once the service has opened the stream of the index-th server it spawned.
        opened: (index: number): Promise<void> => openedAt(index).promise,
        closes: (): number[] => servers.map((server) => server.closes),
    };
};

const OLD_MODEL = { id: "claude-opus-4-6-thinking", inputModalities: ["text", "image"] } as const;
const NEW_MODEL = { id: "claude-opus-5-5-high", inputModalities: ["text", "image"] } as const;
const OLD_SELECTION = { providerID: OPENCODE_GEMINI_PROVIDER, modelID: OLD_MODEL.id };
const NEW_SELECTION = { providerID: OPENCODE_GEMINI_PROVIDER, modelID: NEW_MODEL.id };
const GROK = { providerID: "xai", modelID: "grok-4" };

// The service with Google configured, its catalog a mock that lists the old model until a test says otherwise.
const googleRuntime = (options: Omit<FakedOptions, "gemini"> = {}) => {
    const models = jest.fn<OpenCodeGeminiConfig["models"]>().mockResolvedValue([OLD_MODEL]);
    return { ...runtime({ ...options, gemini: { baseUrl: "http://127.0.0.1:8789", token: "local", models } }), models };
};


// Whether a promise has settled yet, read without awaiting it.
const tracked = <T>(promise: Promise<T>): (() => boolean) => {
    let settled = false;
    promise.then(
        () => {
            settled = true;
        },
        () => {
            settled = true;
        },
    );
    return () => settled;
};

// One turn of the event loop, so detached work the last step started (a stream read, an exit listener) runs.
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const asked = (id: string, sessionID: string, command: string): OpenCodeEvent => ({
    id: `evt_${id}`,
    created: 0,
    type: "permission.asked",
    data: { id, sessionID, action: "shell", resources: [command] },
});

const quietJudge: SessionJudge = { gate: unstubbed<CommandGuard>("gate", { enforcing: true }), push: () => {}, hold: () => () => {} };

const modelIds = (server: FakeServer, provider: string): string[] => Object.keys(server.config.providers?.[provider]?.models ?? {});
const baseOf = (server: FakeServer, provider: string): unknown => server.config.providers?.[provider]?.settings?.["baseURL"];

describe("boot", () => {
    // A cloned repo's opencode.json would otherwise configure this runtime (plugins, tools, permission rules), and a
    // self-update would replace the pinned binary.
    test("a server is spawned locked down, its config inline, with its data home and the daemon's stamp", async () => {
        const fake = runtime({ workspaceRoot: "/visible/worktree" });

        await fake.service.client();

        const { env, binary } = fake.at(0).request;
        expect(env).toMatchObject({
            OPENCODE_DISABLE_PROJECT_CONFIG: "1",
            OPENCODE_DISABLE_AUTOUPDATE: "1",
            XDG_DATA_HOME: XDG,
            [WORKLOAD_ENV]: DAEMON_OWNER,
        });
        // An `opencode` the server starts for itself finds the same binary first, where one was resolved.
        expect(env["PATH"]).toBe(binary === "opencode" ? undefined : `${dirname(binary)}:${process.env["PATH"] ?? ""}`);
        expect(fake.at(0).config).toMatchObject({
            update: "disable",
            share: "disabled",
            permissions: SERVER_PERMISSIONS,
            skills: ["/visible/worktree/.agents/skills", BUILTIN_SKILLS_ROOT],
        });
        expect(modelIds(fake.at(0), "xai")).toEqual([...SEED_XAI_MODELS]);
    });

    test("a failed boot is retried by the next call, and concurrent calls share the one it starts", async () => {
        const fake = runtime();
        const failure = new Error("OpenCode exited before it was ready (code 1). It said: address in use");
        fake.spawnServer.mockRejectedValueOnce(failure);

        await expect(fake.service.client()).rejects.toThrow(failure);
        const [first, second] = await Promise.all([fake.service.client(), fake.service.client()]);

        expect(fake.spawnServer).toHaveBeenCalledTimes(2);
        expect(first).toBe(fake.at(0).fake.client);
        expect(second).toBe(first);
    });

    test("an event stream that never connects fails the boot and closes its server; the next call boots afresh", async () => {
        jest.useFakeTimers();
        const fake = runtime();
        fake.settings.connects = false;

        const booting = fake.service.client();
        const refused = booting.catch((error: Error) => error.message);
        await fake.opened(0);
        await advanceTimersByTimeAsync(15_000);
        expect(await refused).toBe("OpenCode's event stream did not connect.");
        expect(fake.closes()).toEqual([1]);

        fake.settings.connects = true;
        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
        expect(fake.closes()).toEqual([1, 0]);
    });

    // A boot stopped while starting fails once its stream connects, by which time a call made after the stop has
    // published a boot of its own. The stale failure once erased that memo: the next call spawned a third server, and
    // the second then rejected as "stopped while it was starting" though nobody stopped it.
    test("a boot stopped while starting closes its server, and does not erase the boot a later call started", async () => {
        const fake = runtime();
        fake.settings.connects = false;
        const stopped = fake.service.client();
        await fake.opened(0);
        await fake.service.stop();
        const second = fake.service.client();
        await fake.opened(1);

        fake.at(0).fake.stream.connect();
        await expect(stopped).rejects.toThrow(new Error("OpenCode was stopped while it was starting."));
        fake.settings.connects = true;
        const third = fake.service.client();
        fake.at(1).fake.stream.connect();

        const [secondClient, thirdClient] = await Promise.all([second, third]);
        expect(fake.closes()).toEqual([1, 0]);
        expect(secondClient).toBe(fake.at(1).fake.client);
        expect(thirdClient).toBe(secondClient);
    });

    // Two servers on one database corrupt each other's sessions.
    test("a replacement spawns only once the server it replaces has exited, and a call made meanwhile waits for it", async () => {
        const fake = googleRuntime();
        await fake.service.client();
        fake.models.mockResolvedValue([OLD_MODEL, NEW_MODEL]);
        fake.settings.deaf = true;

        const acquiring = fake.service.acquire(NEW_SELECTION);
        await flush();
        const probe = fake.service.client();
        await flush();
        expect(fake.closes()).toEqual([1]);

        fake.at(0).exit("OpenCode's server exited (SIGTERM).");
        const lease = await acquiring;
        expect(await probe).toBe(lease.client);
        expect(lease.client).toBe(fake.at(1).fake.client);
        lease.release();
        fake.settings.deaf = false;
    });

    test("a server that will not end is waited for again by the next call rather than joined by a second", async () => {
        const fake = runtime();
        await fake.service.client();
        fake.settings.deaf = true;
        jest.useFakeTimers();
        const failure = "OpenCode's previous runtime has not finished stopping. Retry once it exits.";
        // Read as settled values: bun's `expect(...).rejects` runs the real event loop until the promise settles, which
        // a fake clock nobody has moved yet never lets happen.
        const outcome = (promise: Promise<unknown>): Promise<string> =>
            promise.then(
                () => "settled without failing",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );

        for (const call of [fake.service.stop, fake.service.client]) {
            const failed = outcome(call());
            await advanceTimersByTimeAsync(10_000);
            expect(await failed).toBe(failure);
        }
        expect(fake.servers).toHaveLength(1);

        fake.settings.deaf = false;
        fake.at(0).exit("OpenCode's server exited (SIGKILL).");
        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
    });

    test("stop is idempotent and leaves the service able to boot a fresh server", async () => {
        const fake = runtime();
        await fake.service.client();
        await fake.service.stop();
        await fake.service.stop();
        expect(fake.closes()).toEqual([1]);

        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
        expect(fake.closes()).toEqual([1, 0]);
    });
});

describe("event stream", () => {
    const judgeOf = (outcome: { readonly allow: true } | { readonly allow: false; readonly reason: string }) => {
        const consulted: string[] = [];
        const frames: AgentEvent[] = [];
        const holds: string[] = [];
        const frame: AgentEvent = { kind: "thinking", text: "weighing the command against the rulebook" };
        const consult: CommandGuard["consult"] = async function* (program) {
            consulted.push(program);
            yield frame;
            return outcome;
        };
        const judge: SessionJudge = {
            gate: unstubbed<CommandGuard>("gate", { enforcing: true, consult }),
            push: (event) => void frames.push(event),
            hold: () => {
                holds.push("held");
                return () => void holds.push("released");
            },
        };
        return { judge, consulted, frames, holds, frame };
    };

    test("an ask for a registered session goes to its judge, and any other's, or one released, gets the standing yes", async () => {
        const fake = runtime();
        await fake.service.client();
        const server = fake.at(0).fake;
        const recorded = judgeOf({ allow: false, reason: "Pushing is the owner's call." });
        const answered = async (id: string, sessionID: string) => {
            const reply = server.nextReply();
            server.stream.push(asked(id, sessionID, "git push origin main"));
            return await reply;
        };
        fake.service.judges.register("ses_judged", recorded.judge);

        expect(await answered("per_1", "ses_judged")).toEqual({ sessionID: "ses_judged", requestID: "per_1", decision: "reject", message: "Pushing is the owner's call." });
        expect(recorded.frames).toEqual([recorded.frame]);
        expect(recorded.holds).toEqual(["held", "released"]);
        expect(await answered("per_2", "ses_other")).toEqual({ sessionID: "ses_other", requestID: "per_2", decision: "once" });

        fake.service.judges.release("ses_judged");
        expect(await answered("per_3", "ses_judged")).toEqual({ sessionID: "ses_judged", requestID: "per_3", decision: "once" });
        expect(recorded.consulted).toEqual(["git push origin main"]);
    });

    test("a stream that breaks and cannot be reopened tells its listeners and stops the server, so the next call boots afresh", async () => {
        const fake = runtime();
        const lease = await fake.service.acquire(GROK);
        const lost: Error[] = [];
        lease.listen({ event: () => {}, lost: (reason) => void lost.push(reason) });
        jest.useFakeTimers();

        fake.at(0).fake.stream.fail(new Error("socket hang up"));

        // The server still runs, so the stream is opened again, three times 250 ms apart times the try.
        await advanceTimersByTimeAsync(1_499);
        expect(lost).toEqual([]);
        await advanceTimersByTimeAsync(1);
        expect(lost).toEqual([new Error("socket hang up")]);
        expect(fake.closes()).toEqual([1]);
        lease.release();
        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
    });

    // A turn mid-prompt on a server the kernel killed once waited for its watchdog: the exit closed the stream without
    // telling its listeners, so it heard only if the dying socket's error beat the exit event.
    test("a server that exits tells the turns listening and is forgotten, so the next call boots afresh", async () => {
        const fake = runtime();
        const lease = await fake.service.acquire(GROK);
        const lost: Error[] = [];
        lease.listen({ event: () => {}, lost: (reason) => void lost.push(reason) });

        fake.at(0).exit("OpenCode's server exited (SIGKILL).");
        await flush();

        expect(lost).toEqual([new Error("OpenCode's server exited (SIGKILL).")]);
        lease.release();
        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
    });

    test("an earlier boot's exit and lost stream leave its replacement alone", async () => {
        const fake = runtime();
        await fake.service.client();
        await fake.service.stop();
        const replacement = await fake.service.client();

        fake.at(0).fake.stream.fail(new Error("socket hang up"));
        await flush();

        expect(await fake.service.client()).toBe(replacement);
        expect(fake.closes()).toEqual([1, 0]);
    });
});

describe("acquisitions", () => {
    test("an idle server registers a newly listed Google model before the next Google turn, routed as the shield says", async () => {
        const fake = googleRuntime({ route: async (provider) => `http://127.0.0.1:9000/${provider}` });
        await fake.service.client();
        fake.models.mockClear();
        // A second discovery would be stale again: the boot must register the exact snapshot the acquisition compared.
        fake.models.mockResolvedValueOnce([OLD_MODEL, NEW_MODEL]);

        const lease = await fake.service.acquire(NEW_SELECTION);

        expect(lease.client).toBe(fake.at(1).fake.client);
        expect(fake.closes()).toEqual([1, 0]);
        expect(fake.models).toHaveBeenCalledTimes(1);
        expect(modelIds(fake.at(1), OPENCODE_GEMINI_PROVIDER)).toEqual([OLD_MODEL.id, NEW_MODEL.id]);
        expect([baseOf(fake.at(1), "xai"), baseOf(fake.at(1), OPENCODE_GEMINI_PROVIDER)]).toEqual(["http://127.0.0.1:9000/grok", "http://127.0.0.1:9000/gemini/v1"]);
        lease.release();
    });

    // The daemon's translator gateway stands in for the translator's root (translator-gateway.ts), its address minted at
    // each boot; the shield, where it stands, stands in front of that address rather than the translator's.
    test("Google's requests go to the gateway address minted at boot, and the shield stands in front of it", async () => {
        const MINTED = "http://127.0.0.1:7777/translator-gateway/s-1";
        const gemini = { baseUrl: "http://127.0.0.1:8789", token: "local", models: async () => [OLD_MODEL], gateway: async () => MINTED };
        const plain = runtime({ gemini });
        await plain.service.client();
        expect(baseOf(plain.at(0), OPENCODE_GEMINI_PROVIDER)).toBe(`${MINTED}/v1`);

        const shielded = runtime({ gemini, route: async (provider, upstream) => `http://127.0.0.1:9000/${provider}?${upstream}` });
        await shielded.service.client();
        expect(baseOf(shielded.at(0), OPENCODE_GEMINI_PROVIDER)).toBe(`http://127.0.0.1:9000/gemini?${MINTED}/v1`);
    });

    test.each<[change: string, next: GeminiModels, restarts: boolean]>([
        ["drops a modality", [{ id: OLD_MODEL.id, inputModalities: ["text"] }, NEW_MODEL], true],
        // A server booted before the translator's windows were read runs every Google model as a 200k one.
        ["publishes a window", [{ ...OLD_MODEL, contextWindow: 1_048_576, outputLimit: 262_144 }, NEW_MODEL], true],
        ["is only reordered", [NEW_MODEL, { id: OLD_MODEL.id, inputModalities: ["image", "text"] }], false],
        // A refresh that found nothing keeps the working registration.
        ["is empty", [], false],
    ])("a Google catalog that %s restarts an idle server: %p", async (_change, next, restarts) => {
        const fake = googleRuntime();
        fake.models.mockResolvedValueOnce([OLD_MODEL, NEW_MODEL]).mockResolvedValue(next);
        await fake.service.client();

        const lease = await fake.service.acquire(OLD_SELECTION);

        expect(fake.closes()).toEqual(restarts ? [1, 0] : [0]);
        lease.release();
    });

    test("a server another turn or a session judge holds is kept, and only a model it lacks is refused until it is idle", async () => {
        const fake = googleRuntime();
        const grok = await fake.service.acquire(GROK);
        fake.models.mockResolvedValue([OLD_MODEL, NEW_MODEL]);
        const refused = async () => await expect(fake.service.acquire(NEW_SELECTION)).rejects.toThrow(/still running other turns\. Send again once they finish to use claude-opus-5-5-high\.$/);

        const existing = await fake.service.acquire(OLD_SELECTION);
        expect(existing.client).toBe(grok.client);
        await refused();
        grok.release();
        // Released twice, a lease still counts once: the other turn keeps the server.
        grok.release();
        await refused();
        fake.service.judges.register("ses_1", quietJudge);
        existing.release();
        await refused();
        expect(fake.closes()).toEqual([0]);

        fake.service.judges.release("ses_1");
        const [next, beside] = await Promise.all([fake.service.acquire(NEW_SELECTION), fake.service.acquire(NEW_SELECTION)]);
        expect(next.client).toBe(fake.at(1).fake.client);
        expect(beside.client).toBe(next.client);
        expect(fake.closes()).toEqual([1, 0]);
        next.release();
        beside.release();
    });

    test("a stalled Google catalog read gives up after five seconds without holding up warm Grok, and the queue runs in order behind it", async () => {
        const fake = googleRuntime();
        const previous = await fake.service.client();
        const entered = Promise.withResolvers<void>();
        const stalled = Promise.withResolvers<GeminiModels>();
        fake.models.mockImplementationOnce(() => {
            entered.resolve();
            return stalled.promise;
        });
        jest.useFakeTimers();

        const grok = await fake.service.acquire(GROK);
        const google = fake.service.acquire(OLD_SELECTION);
        const queued = fake.service.acquire(GROK);
        const settled = [tracked(google), tracked(queued)];
        await entered.promise;
        await advanceTimersByTimeAsync(4_999);
        expect(settled.map((done) => done())).toEqual([false, false]);
        await advanceTimersByTimeAsync(1);

        const leases = [grok, await google, await queued];
        expect(leases.map((lease) => lease.client)).toEqual([previous, previous, previous]);
        for (const lease of leases) {
            lease.release();
        }
    });

    test("a server booted while Google's catalog could not be read runs Grok alone, and registers Google on its next turn", async () => {
        const fake = googleRuntime();
        fake.models.mockRejectedValueOnce(new Error("translator unavailable"));
        await fake.service.client();
        expect(Object.keys(fake.at(0).config.providers ?? {})).toEqual(["xai"]);

        const lease = await fake.service.acquire(OLD_SELECTION);

        expect(modelIds(fake.at(1), OPENCODE_GEMINI_PROVIDER)).toEqual([OLD_MODEL.id]);
        lease.release();
    });

    test("a failed boot or refresh neither poisons the acquisitions queued behind it nor leaks a lease", async () => {
        const fake = googleRuntime();
        const failure = new Error("boot failed");
        fake.spawnServer.mockRejectedValueOnce(failure);

        const failed = fake.service.acquire(OLD_SELECTION);
        const waiting = fake.service.acquire(OLD_SELECTION);
        await expect(failed).rejects.toThrow(failure);
        (await waiting).release();

        // Had the failed acquisition kept its count, this server would read as busy and refuse the new model.
        fake.models.mockResolvedValue([OLD_MODEL, NEW_MODEL]);
        fake.spawnServer.mockRejectedValueOnce(failure);
        await expect(fake.service.acquire(NEW_SELECTION)).rejects.toThrow(failure);
        const next = await fake.service.acquire(NEW_SELECTION);
        expect(fake.closes()).toEqual([1, 0]);
        expect(modelIds(fake.at(1), OPENCODE_GEMINI_PROVIDER)).toEqual([OLD_MODEL.id, NEW_MODEL.id]);
        next.release();
    });
});

// A hosted route (opencode-routes.ts) is one more provider entry fixed at spawn: written into the boot's config, reread at
// each hosted acquisition, and the server restarted onto a changed set only while nothing else runs on it.
describe("hosted routes", () => {
    const KIMI: OpenCodeRouteEntry = {
        id: "intentic-route-kimi",
        provider: "kimi",
        label: "Kimi Code",
        wire: "openai-chat",
        base: "http://127.0.0.1:8789",
        path: "/v1",
        token: "local",
        shield: "kimi",
        models: [{ id: "kimi-k3" }],
    };
    const K3 = { providerID: KIMI.id, modelID: "kimi-k3" };
    const K4 = { providerID: KIMI.id, modelID: "kimi-k4" };

    test("a changed set restarts an idle server, routed through the shield; busy, only a model it lacks is refused", async () => {
        const routes = jest.fn<NonNullable<ServiceOptions["routes"]>>().mockResolvedValue([KIMI]);
        const fake = runtime({ routes, route: async (provider) => `http://127.0.0.1:9000/${provider}` });
        const held = await fake.service.acquire(K3);
        expect(baseOf(fake.at(0), KIMI.id)).toBe("http://127.0.0.1:9000/kimi/v1");
        routes.mockResolvedValue([{ ...KIMI, models: [{ id: "kimi-k3" }, { id: "kimi-k4" }] }]);

        await expect(fake.service.acquire(K4)).rejects.toThrow(
            "Kimi Code's connection changed while OpenCode's shared server was running other turns. Send again once they finish.",
        );
        const existing = await fake.service.acquire(K3);
        expect(existing.client).toBe(held.client);
        existing.release();
        held.release();

        const next = await fake.service.acquire(K4);
        expect(modelIds(fake.at(1), KIMI.id)).toEqual(["kimi-k3", "kimi-k4"]);
        next.release();
        // Unchanged since: the same server serves the next one.
        (await fake.service.acquire(K4)).release();
        expect(fake.closes()).toEqual([1, 0]);
    });

    test("a route read that fails boots without the routes, and the next hosted turn registers them", async () => {
        const routes = jest.fn<NonNullable<ServiceOptions["routes"]>>().mockResolvedValue([KIMI]).mockRejectedValueOnce(new Error("translator down"));
        const fake = runtime({ routes });
        await fake.service.client();
        expect(Object.keys(fake.at(0).config.providers ?? {})).toEqual(["xai"]);

        const lease = await fake.service.acquire(K3);
        expect(modelIds(fake.at(1), KIMI.id)).toEqual(["kimi-k3"]);
        lease.release();
    });
});

describe("idle stop", () => {
    const IDLE_MS = 30 * 60_000;

    test("a server is stopped once nothing used it for half an hour, never while a turn or a session judge holds it", async () => {
        jest.useFakeTimers();
        const fake = runtime();
        const lease = await fake.service.acquire(GROK);
        fake.service.judges.register("ses_1", quietJudge);

        await advanceTimersByTimeAsync(IDLE_MS * 2);
        lease.release();
        await advanceTimersByTimeAsync(IDLE_MS * 2);
        expect(fake.closes()).toEqual([0]);

        // The span runs from the last use, so the judge's release finds it long over; a call starts it again.
        await fake.service.client();
        fake.service.judges.release("ses_1");
        await advanceTimersByTimeAsync(IDLE_MS - 1);
        expect(fake.closes()).toEqual([0]);
        await advanceTimersByTimeAsync(1);
        expect(fake.closes()).toEqual([1]);

        expect(await fake.service.client()).toBe(fake.at(1).fake.client);
    });
});

describe("shielded", () => {
    const GATEWAY = "http://127.0.0.1:9000/gateway";

    test("an idle server booted under the other routing is closed, and the next boots routed as the shield now says", async () => {
        let shield = false;
        const fake = runtime({ route: async () => (shield ? GATEWAY : undefined) });
        // Nothing booted: nothing to wait for, and nothing boots to ask.
        expect(await fake.service.shielded()).toBe(true);
        expect(fake.servers).toEqual([]);
        await fake.service.client();
        expect(await fake.service.shielded()).toBe(true);
        expect(fake.closes()).toEqual([0]);

        shield = true;
        expect(await fake.service.shielded()).toBe(true);
        expect(fake.closes()).toEqual([1]);

        await fake.service.client();
        expect(baseOf(fake.at(1), "xai")).toBe(GATEWAY);
    });

    test("a busy unshielded server is told of, including through an acquisition's own setup, and goes once it is idle", async () => {
        let shield = false;
        const fake = googleRuntime({ route: async () => (shield ? GATEWAY : undefined) });
        await fake.service.client();
        const entered = Promise.withResolvers<void>();
        const discovery = Promise.withResolvers<GeminiModels>();
        fake.models.mockImplementationOnce(() => {
            entered.resolve();
            return discovery.promise;
        });

        const acquiring = fake.service.acquire(OLD_SELECTION);
        await entered.promise;
        shield = true;
        expect(await fake.service.shielded()).toBe(false);
        discovery.resolve([OLD_MODEL]);
        const lease = await acquiring;
        expect(await fake.service.shielded()).toBe(false);
        expect(fake.closes()).toEqual([0]);

        lease.release();
        expect(await fake.service.shielded()).toBe(true);
        expect(fake.closes()).toEqual([1]);
    });

    test("a busy server still routed through the gateway the shield no longer needs stays, a harmless relay", async () => {
        let shield = true;
        const fake = runtime({ route: async () => (shield ? GATEWAY : undefined) });
        const lease = await fake.service.acquire(GROK);

        shield = false;
        expect(await fake.service.shielded()).toBe(true);
        expect(fake.closes()).toEqual([0]);
        lease.release();
    });
});

// A session wrongly called gone starts the conversation over without its history.
test.each<[what: string, failure: Error, migration: MigrationV1StatusOutput, answer: false | string]>([
    ["is gone once its OpenCode 1 import is done", Object.assign(new Error("gone"), { name: "SessionNotFoundError" }), { status: "completed" }, false],
    ["cannot be called gone while that import runs", Object.assign(new Error("gone"), { name: "SessionNotFoundError" }), { status: "required" }, "still moving its earlier sessions"],
    ["cannot be called gone when the server could not be asked", new Error("fetch failed"), { status: "completed" }, "fetch failed"],
])("a session the server does not answer for %s", async (_what, failure, migration, answer) => {
    const fake = runtime();
    await fake.service.client();
    fake.at(0).fake.session.get.mockRejectedValue(failure);
    fake.at(0).fake.migration.status.mockResolvedValue(migration);

    const said = await fake.service.sessionExists("ses_1").catch((error: Error) => error.message);
    expect(said).toEqual(answer === false ? false : expect.stringContaining(answer));
});

test("disconnect removes the provider's credentials through the server, and no other provider's", async () => {
    const fake = runtime();
    await fake.service.client();
    const entry = (id: string, integrationID: string): CredentialEntry => ({ id, integrationID, label: id, active: true, value: { type: "key", key: `${id}-key` } });
    fake.at(0).fake.credential.list.mockResolvedValue([entry("cred_grok", "xai"), entry("cred_other", "anthropic"), entry("cred_grok_2", "xai")]);

    await fake.service.disconnect("xai");

    expect(fake.at(0).fake.credential.remove.mock.calls).toEqual([[{ credentialID: "cred_grok" }], [{ credentialID: "cred_grok_2" }]]);
});

describe("MCP mounting", () => {
    const DIRECTORY = `${WORKSPACE_ROOT}/worktree`;
    const NAME = "intentic_0a1b2c3d_web";
    // The wait after a change for OpenCode's tool list to rebuild (MCP_SETTLE_MS), carried on fake time.
    const SETTLE_MS = 300;
    const configFor = (token: string): McpRemoteConfig => ({
        type: "remote",
        url: "http://127.0.0.1:7000/mcp/web",
        headers: { Authorization: `Bearer ${token}` },
        oauth: false,
        codemode: false,
    });
    const serverFor = (token: string): OpenCodeMcpServer => ({ name: NAME, config: configFor(token) });

    // A booted service under fake time, so the mount's settling wait takes none.
    const booted = async () => {
        const fake = runtime();
        await fake.service.client();
        jest.useFakeTimers();
        return fake;
    };
    const mount = async (service: OpenCodeService, servers: readonly OpenCodeMcpServer[]): Promise<() => Promise<void>> => {
        const mounting = service.mount(DIRECTORY, servers);
        await advanceTimersByTimeAsync(SETTLE_MS);
        return mounting;
    };

    test("a name two turns hold carries the newer turn's config, and the older one's again once the newer lets go", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;

        const releaseOlder = await mount(fake.service, [serverFor("turn-1")]);
        const releaseNewer = await mount(fake.service, [serverFor("turn-2")]);
        await releaseNewer();
        await releaseOlder();
        await releaseOlder();

        expect(opencode.mcpCalls).toEqual([
            { call: "add", server: NAME, directory: DIRECTORY, config: configFor("turn-1") },
            { call: "add", server: NAME, directory: DIRECTORY, config: configFor("turn-2") },
            { call: "add", server: NAME, directory: DIRECTORY, config: configFor("turn-1") },
            { call: "remove", server: NAME, directory: DIRECTORY },
        ]);
    });

    // A turn that goes on over a restart of the daemon (held/): its session may be in a call to one of them right now.
    test("a turn an earlier daemon mounted for keeps the servers still connected as they are, and mounts the rest", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;
        const OTHER = "intentic_0a1b2c3d_ui";
        const connected = (name: string) => ({ name, status: { status: "connected" as const } });
        opencode.mcp.list.mockResolvedValueOnce({ location: { directory: DIRECTORY }, data: [connected(NAME)] }).mockResolvedValue({ location: { directory: DIRECTORY }, data: [connected(NAME), connected(OTHER)] });

        const mounting = fake.service.mount(DIRECTORY, [serverFor("turn-1"), { ...serverFor("turn-1"), name: OTHER }], true);
        await advanceTimersByTimeAsync(SETTLE_MS);
        const release = await mounting;
        expect(opencode.mcpCalls.map(({ call, server }) => [call, server])).toEqual([["add", OTHER]]);
        await release();
        expect(opencode.mcpCalls.slice(1).map(({ call, server }) => [call, server])).toEqual([["remove", NAME], ["remove", OTHER]]);
    });

    test("the older holder letting go first leaves the newer turn's config in place", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;

        const releaseOlder = await mount(fake.service, [serverFor("turn-1")]);
        const releaseNewer = await mount(fake.service, [serverFor("turn-2")]);
        await releaseOlder();
        expect(opencode.mcpCalls.map(({ call }) => call)).toEqual(["add", "add"]);
        await releaseNewer();
        expect(opencode.mcpCalls.at(-1)).toEqual({ call: "remove", server: NAME, directory: DIRECTORY });
    });

    test("a server still pending when the connect window closes is given up on, and the turn goes on without it", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;
        opencode.mcp.list.mockResolvedValue({ location: { directory: DIRECTORY }, data: [{ name: NAME, status: { status: "pending" } }] });

        const mounting = fake.service.mount(DIRECTORY, [serverFor("turn-1")]);
        const settled = tracked(mounting);
        await advanceTimersByTimeAsync(15_000 + SETTLE_MS - 1);
        expect(settled()).toBe(false);
        await advanceTimersByTimeAsync(1);
        const release = await mounting;

        // Asked once after the add: OpenCode said nothing changed, so nothing was asked again.
        expect(opencode.mcp.list).toHaveBeenCalledTimes(1);
        await release();
        expect(opencode.mcpCalls.map(({ call }) => call)).toEqual(["add", "remove"]);
    });

    test("a just-added name absent until reconciliation is asked about again on each status change, through pending to connected", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;
        opencode.mcp.list
            .mockResolvedValueOnce({ location: { directory: DIRECTORY }, data: [] })
            .mockResolvedValueOnce({ location: { directory: DIRECTORY }, data: [{ name: NAME, status: { status: "pending" } }] });
        const changed = (server: string): OpenCodeEvent => ({
            id: `evt_mcp_${server}`,
            created: 0,
            type: "mcp.status.changed",
            location: { directory: DIRECTORY },
            data: { server },
        });

        const mounting = fake.service.mount(DIRECTORY, [serverFor("turn-1")]);
        const settled = tracked(mounting);
        await advanceTimersByTimeAsync(5_000);
        expect([settled(), opencode.mcp.list.mock.calls.length]).toEqual([false, 1]);
        // Another server's change is not this one's.
        fake.at(0).fake.stream.push(changed("someone_else"));
        await advanceTimersByTimeAsync(0);
        expect(opencode.mcp.list).toHaveBeenCalledTimes(1);
        fake.at(0).fake.stream.push(changed(NAME));
        await advanceTimersByTimeAsync(0);
        expect([settled(), opencode.mcp.list.mock.calls.length]).toEqual([false, 2]);
        fake.at(0).fake.stream.push(changed(NAME));
        await advanceTimersByTimeAsync(0);
        expect(opencode.mcp.list).toHaveBeenCalledTimes(3);
        // Connected: the turn waits for the directory's rebuild, which OpenCode says by republishing its agents.
        fake.at(0).fake.stream.push({ id: "evt_agents", created: 0, type: "agent.updated", location: { directory: DIRECTORY }, data: {} });
        await advanceTimersByTimeAsync(0);
        expect(settled()).toBe(true);
        const release = await mounting;
        expect(opencode.mcp.list).toHaveBeenCalledTimes(3);
        await release();
        expect(opencode.mcpCalls.map(({ call }) => call)).toEqual(["add", "remove"]);
    });

    test("a server OpenCode refuses to add is left out rather than failing the turn", async () => {
        const fake = await booted();
        const opencode = fake.at(0).fake;
        opencode.mcp.add.mockRejectedValueOnce(new Error("invalid MCP config"));

        const release = await fake.service.mount(DIRECTORY, [serverFor("turn-1")]);

        expect(opencode.mcp.add).toHaveBeenCalledTimes(1);
        expect(opencode.mcp.list).not.toHaveBeenCalled();
        await release();
    });

    test("mounts are forgotten when the server stops, and mount again on the next boot with the next turn's bearer", async () => {
        const fake = await booted();
        const releaseOld = await mount(fake.service, [serverFor("turn-1")]);

        await fake.service.stop();
        jest.useRealTimers();
        await fake.service.client();
        jest.useFakeTimers();
        const releaseNew = await mount(fake.service, [serverFor("turn-2")]);
        // The stopped server's holder letting go late reaches neither server.
        await releaseOld();
        await releaseNew();

        expect(fake.at(0).fake.mcpCalls).toEqual([{ call: "add", server: NAME, directory: DIRECTORY, config: configFor("turn-1") }]);
        expect(fake.at(1).fake.mcpCalls).toEqual([
            { call: "add", server: NAME, directory: DIRECTORY, config: configFor("turn-2") },
            { call: "remove", server: NAME, directory: DIRECTORY },
        ]);
    });
});
