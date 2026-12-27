import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { endpointProvider, loopsOf, signInKeptBy } from "@intentic/sandbox-contract/models/agent-catalog";
import { MINTED_PROVIDERS, NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentLoop, AgentProvider, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import pino from "pino";
import type { TurnContext } from "../../agent/providers/adapter.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import type { Services } from "../../composition.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { TRANSLATOR_GATEWAY_PATH } from "../../http/translator-gateway-url.js";
import { NO_LOG_FILES } from "../../logger.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";
import * as cursorSdkOriginal from "../../runtimes/cursor/cursor-sdk.js";
import * as devinCliOriginal from "../../runtimes/devin/devin-cli.js";
import * as museCliOriginal from "../../runtimes/muse/muse-cli.js";
import type { RunnerStore } from "../runner-peer.js";

/* A RUNNER RUNS WHAT ITS SANDBOX RUNS. A real runner-mode daemon with nothing connected plans a turn on every loop of every
   provider whose sign-in the sandbox keeps, against a parent that holds one account of each. 2026-12-27: cart-r4pe, on
   Gemini, was refused on "omen" with "Connect your Google sign-in" beside its parent's seventeen Google accounts, and
   Cursor, Devin, Codex, Kimi, Z.ai and Meta would have been on any loop but Claude Code's. */

// The vendors' programs are not what is planned here, and none may be downloaded by a suite: each is there and answers nothing.
const present = async (): Promise<string> => "/bin/false";
const emptySdk = async () => ({ Cursor: { models: { list: async () => [] } } });
jest.doMock("../../runtimes/devin/devin-cli.js", () => ({ ...devinCliOriginal, devinCli: present, ensureDevinCli: present }));
jest.doMock("../../runtimes/muse/muse-cli.js", () => ({ ...museCliOriginal, museCli: present, ensureMuseCli: present }));
jest.doMock("../../runtimes/cursor/cursor-sdk.js", () => ({ ...cursorSdkOriginal, cursorSdk: emptySdk, ensureCursorSdk: emptySdk }));

const { createApp } = await import("../../app.js");
const { createServices, servicesTeardown } = await import("../../composition.js");
const { parentCredentialSource } = await import("../runner-credentials.js");
const { parentSignIns } = await import("./parent-sign-ins.js");

const RUNNER_TOKEN = "irt_omen";
const LOCAL_BEARER = "local-bearer";
const LAB = endpointProvider("lab");
const DEN = endpointProvider("den");

const root = mkdtempSync(join(tmpdir(), "runner-sign-ins-"));
const cards = parkedCards(memoryFleet().conversations);
const execution = rootExecution({ localCwd: root });

// What reached the parent's own upstreams, by the path and the credential each came with.
const upstream: { readonly path: string; readonly authorization: string | null; readonly key: string | null; readonly body: string }[] = [];

const servers: ServerType[] = [];
const listening = async (fetch: (request: Request) => Response | Promise<Response>): Promise<string> => {
    const server = serve({ fetch, port: 0, hostname: "127.0.0.1" });
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    // SAFETY: a server listening on a TCP port answers its address as AddressInfo.
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
};

const SUBSCRIPTIONS = Object.fromEntries((["codex", "grok", "kimi", "gemini"] as const).map((provider) => [provider, [{ name: `${provider}-a.json`, label: `${provider}@example.com` }]])) as Awaited<
    ReturnType<Services["cliProxy"]["accounts"]>
>;

const parentOf = async (): Promise<Services> => {
    const url = await listening(async (request) => {
        const { pathname } = new URL(request.url);
        upstream.push({ path: pathname, authorization: request.headers.get("authorization"), key: request.headers.get("x-api-key"), body: await request.text() });
        return Response.json({ served: pathname });
    });
    const parent = services({
        config: { ...testConfig, historyRoot: join(root, "parent-history"), translator: { url: `${url}/translator`, token: LOCAL_BEARER } },
        runners: unstubbed<RunnerStore>("runners", {
            verify: async (token) => (token === RUNNER_TOKEN ? { kind: "enrolled", id: "omen", card: "runner-omen" } : { kind: "unknown" }),
        }),
        capabilities: memoryCapabilitiesStore([
            { id: "lab", kind: "endpoint", config: { baseUrl: `${url}/lab/v1`, protocol: "openai", apiKey: "owner-key" } },
            { id: "den", kind: "endpoint", config: { baseUrl: `${url}/den`, protocol: "anthropic", apiKey: "owner-key" } },
        ]),
        cliProxy: {
            accounts: async () => SUBSCRIPTIONS,
            models: async (provider) => [{ id: `${provider}-model`, label: provider }],
            planModels: async () => [],
            refusedModels: async () => [],
            retiredModels: async () => [],
        },
        translatorGateway: unstubbed<Services["translatorGateway"]>("translatorGateway", { baseUrlFor: async (provider) => `${url}${TRANSLATOR_GATEWAY_PATH}/${provider}` }),
        cursorStore: unstubbed<Services["cursorStore"]>("cursorStore", { credentials: async () => [{ id: "cursor-a", apiKey: "cursor-key", connectedAt: 0 }] }),
        devinStore: unstubbed<Services["devinStore"]>("devinStore", { credentials: async () => [{ id: "devin-a", apiKey: "devin-key", connectedAt: 0 }] }),
        endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", { models: async () => ({ models: [{ id: "lab-model", label: "Lab" }], default: "lab-model" }) }),
    });
    for (const provider of MINTED_PROVIDERS) {
        await parent.minted[provider].store.connect({ apiKey: `${provider}-key`, variant: provider === "zai" ? "zai" : "meta", signInToken: "mints-more-keys" });
    }
    return parent;
};

const parent = await parentOf();
const parentUrl = await listening((request) => createApp(parent).fetch(request));
const identity = { parentUrl, id: "omen", token: RUNNER_TOKEN, enrolledAt: 0 };

const daemon = (name: string): Services => {
    const [workspaceRoot, historyRoot, agentAuthDir] = ["work", "history", "auth"].map((part) => join(root, name, part)) as [string, string, string];
    for (const dir of [workspaceRoot, historyRoot, agentAuthDir]) {
        mkdirSync(dir, { recursive: true });
    }
    // A translator of its own, as every published image has one, with no account in it.
    return createServices({ ...testConfig, workspaceRoot, historyRoot, agentAuthDir, translator: { url: "http://127.0.0.1:1", token: LOCAL_BEARER } }, pino({ level: "silent" }), NO_LOG_FILES);
};

const runner = daemon("runner");
const lending = { ...parentCredentialSource(identity, { warn: () => undefined }), signIns: parentSignIns(identity) };
runner.runnerParent.current = lending;

afterAll(async () => {
    execution.release();
    for (const stop of servicesTeardown(runner)) {
        await stop();
    }
    for (const server of servers) {
        server.close();
    }
    rmSync(root, { recursive: true, force: true });
});

const context: TurnContext = {
    base: { execution: execution.context, spec: { prompt: "hi", cwd: root }, policy: {}, tools: {}, hooks: { cards }, signal: new AbortController().signal },
    attachmentPaths: [],
    localCwd: root,
    effectiveCwd: root,
    cliEnv: {},
    steering: undefined,
    settings: SandboxSettingsSchema.parse({}),
};

const planned = async (on: Services, provider: AgentProvider, loop: AgentLoop) =>
    // SAFETY: a turn as the door routes it, with only what a plan reads.
    on.adapters.for(provider, loop).preflight(on, { prompt: "hi", conversationId: "cart-r4pe", agent: provider, harness: loop } as RoutedAgentTurn, context, []);

// An Anthropic endpoint speaks nothing Codex and Muse do, wherever they run.
const spoken = (provider: AgentProvider, loop: AgentLoop): boolean => provider !== DEN || loop === "claude-code" || loop === "opencode";
const KEPT_HERE: [AgentProvider, AgentLoop][] = [...NATIVE_PROVIDERS, LAB, DEN].flatMap((provider) =>
    loopsOf(provider)
        .filter((loop) => provider !== "claude" && signInKeptBy(provider, loop) === "sandbox" && spoken(provider, loop))
        .map((loop): [AgentProvider, AgentLoop] => [provider, loop]),
);

const ownDaemon = daemon("alone");
afterAll(async () => {
    for (const stop of servicesTeardown(ownDaemon)) {
        await stop();
    }
});

describe("a turn planned on a runner with nothing connected", () => {
    test.each(KEPT_HERE)("%s on %s runs on its parent's sign-in", async (provider, loop) => {
        const plan = await planned(runner, provider, loop);
        expect(plan.ok ? "planned" : plan.message).toBe("planned");
        // What the loop is handed holds no key of the owner's endpoint and no sign-in that mints others; the token that opens
        // the parent's runner doors is Claude Code's alone, which has asked those doors directly since runners existed.
        const handed = JSON.stringify(plan.ok ? [plan.request.credential, plan.request.spec] : []);
        expect(handed).not.toContain("owner-key");
        expect(handed).not.toContain("mints-more-keys");
        expect(handed.includes(RUNNER_TOKEN)).toBe(loop === "claude-code" && provider !== "zai");
    });

    // The same daemon with no parent is what a runner's loops read before 2026-12-27, and what every one of them said.
    test.each(KEPT_HERE)("%s on %s is refused where no parent lends it", async (provider, loop) => {
        expect(await planned(ownDaemon, provider, loop)).toMatchObject({ ok: false });
    });

    // The Claude Code loop asks for its credential turn by turn, on whatever it is run for; every other pair is one this
    // table must name, or a program's own (agent-catalog.ts signInKeptBy).
    test("only a sign-in a vendor's program keeps is left out", () => {
        const left = NATIVE_PROVIDERS.flatMap((provider) => loopsOf(provider).filter((loop) => signInKeptBy(provider, loop) === "program").map((loop) => `${provider} on ${loop}`));
        expect(left).toEqual(["grok on opencode", "grok on vendor", "kimi on vendor"]);
    });

    test("names an account the conversation is on, and the parent's pick where it names none", async () => {
        const plan = await planned(runner, "devin", "vendor");
        expect(plan).toMatchObject({ ok: true, account: "devin-a" });
    });

    test("says the parent is out of reach, never that an account is missing", async () => {
        const gone = { ...identity, parentUrl: "http://127.0.0.1:1" };
        runner.runnerParent.current = { ...parentCredentialSource(gone, { warn: () => undefined }), signIns: parentSignIns(gone) };
        try {
            await expect(planned(runner, "gemini", "opencode")).rejects.toThrow("could not reach the sandbox it works for");
            expect(await planned(runner, "claude", "claude-code")).toMatchObject({ ok: false, message: expect.stringContaining("could not reach the sandbox it works for") });
        } finally {
            runner.runnerParent.current = lending;
        }
    });

    test("falls back to this daemon's own stores under a parent from before it lent any", async () => {
        const older = parentSignIns(identity, Object.assign(async () => new Response(null, { status: 404 }), { preconnect: () => {} }));
        expect(await older.call({ store: "cursor", call: "credentials", args: [] })).toEqual({ lends: false });
    });
});

describe("the parent's sign-ins door", () => {
    const asked = (body: unknown, token = RUNNER_TOKEN) =>
        fetch(`${parentUrl}/system/runners/sign-ins`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

    test("answers an enrolled runner alone", async () => {
        expect((await asked({ store: "cursor", call: "credentials", args: [] }, "irt_nobody")).status).toBe(401);
        expect(await (await asked({ store: "cursor", call: "credentials", args: [] })).json()).toEqual({ value: [{ id: "cursor-a", apiKey: "cursor-key", connectedAt: 0 }] });
    });

    test("lends a minted key without the sign-in that mints others", async () => {
        const text = await (await asked({ store: "meta", call: "credentials", args: [] })).text();
        expect(text).toContain("meta-key");
        expect(text).not.toContain("mints-more-keys");
    });

    // Nothing that writes an account is lent, however it is spelled.
    test.each([
        ["cursor", "write"],
        ["devin", "clear"],
        ["meta", "connect"],
        ["translator", "disconnect"],
        ["cursor", "constructor"],
        ["constructor", "name"],
        ["secrets", "read"],
    ])("refuses %s.%s", async (store, call) => {
        expect((await asked({ store, call, args: [] })).status).toBe(422);
    });
});

describe("a model request a runner's loop sends", () => {
    // From the loop on the runner, through the runner's own address for it and the parent's door, to the parent's upstream.
    const sent = async (source: string, path: string, bearer = LOCAL_BEARER) => {
        const base = await runner.parentModels.baseUrlFor(source);
        const response = await createApp(runner).request(`${new URL(base ?? "").pathname}${path}`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "x-api-key": bearer }, body: "{\"q\":1}" });
        return { status: response.status, seen: upstream.at(-1) };
    };

    test.each([
        ["a subscription, placed on one account by the parent's gateway", "translator:gemini", "/v1/chat/completions?x=1", `${TRANSLATOR_GATEWAY_PATH}/gemini/v1/chat/completions`, `Bearer ${LOCAL_BEARER}`],
        ["what the translator re-serves", "translator", "/v1/messages", "/translator/v1/messages", `Bearer ${LOCAL_BEARER}`],
        ["the owner's endpoint, on the key only the parent has", "endpoint:lab", "/v1/chat/completions", "/lab/v1/chat/completions", "Bearer owner-key"],
    ])("reaches %s", async (_what, source, path, reached, authorization) => {
        expect(await sent(source, path)).toEqual({ status: 200, seen: { path: reached, authorization, key: null, body: "{\"q\":1}" } });
    });

    // The Claude Code loop asks the credential door, which names the door its requests go through: an endpoint on the parent's
    // own network is no address on the runner's machine.
    test("reaches an Anthropic endpoint of the owner's from Claude Code too, signed in to as it is at home", async () => {
        const resolved = await lending.resolve({ agent: DEN, model: "lab-model" });
        const endpoint = resolved.ok ? resolved.credentials.endpoint : undefined;
        expect(endpoint?.authToken).toBe(RUNNER_TOKEN);
        const response = await fetch(`${endpoint?.baseUrl ?? ""}/v1/messages`, { method: "POST", headers: { authorization: `Bearer ${endpoint?.authToken ?? ""}` }, body: "{}" });
        expect(response.status).toBe(200);
        expect(upstream.at(-1)).toEqual({ path: "/den/v1/messages", authorization: "Bearer owner-key", key: null, body: "{}" });
    });

    test("goes nowhere without the loop's bearer, for a source the parent lacks, or on a sandbox with no parent", async () => {
        const before = upstream.length;
        expect((await sent("translator:gemini", "/v1/models", "someone")).status).toBe(401);
        expect((await sent("endpoint:gone", "/v1/models")).status).toBe(404);
        expect((await sent("translator:nobody", "/v1/models")).status).toBe(404);
        expect(await ownDaemon.parentModels.baseUrlFor("translator:gemini")).toBeUndefined();
        expect((await createApp(runner).request("/parent-models/forged/v1/models", { headers: { authorization: `Bearer ${LOCAL_BEARER}` } })).status).toBe(404);
        expect(upstream.length).toBe(before);
    });
});
