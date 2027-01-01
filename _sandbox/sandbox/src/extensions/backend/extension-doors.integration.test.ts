import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import { ExtensionManifestSchema, PUBLIC_ROUTE_TURNSTILE_HEADER } from "@intentic/extension-manifest";
import { EXTENSION_CALLER_HEADER, PUBLIC_DOOR_POW_CALLER_HEADER, PUBLIC_DOOR_POW_HEADER } from "@intentic/sandbox-contract/extension-protocol";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { setupsFromRoleLists } from "@intentic/sandbox-contract/models/model-setups";
import type { TurnSpec } from "../../agent/providers/agent-request.js";
import { z } from "zod";
import { createApp } from "../../app.js";
import type { ProvenCaller } from "../../auth/auth.js";
import type { AutomationRecord } from "../../automations/automations-store.js";
import { memoryAutomationsStore } from "../../automations/automations-slice.testing.js";
import { approveExtension } from "../../capabilities/extension-inventory/extension-approvals.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { extensionDir, workspaceExtensionsRoot } from "../../capabilities/extension-dirs.js";
import { installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { createExtensionBackend } from "./backend-supervisor.js";
import { mintCallerAssertion } from "./caller-assertion.js";
import { solve } from "./public-door.testing.js";

// The two doors into an extension's backend that a stranger and a person each come through, end to end against a real
// spawned backend host, tried the way an attacker would: a public route's call unsigned, forged, replayed, from an origin
// off the list, without its proof of work, too large or too often; and a person's assertion carried by the wrong
// credential, to the wrong extension, past its window, or by someone the roster no longer holds. Nothing refused may
// reach the backend, and every turn POST /agent starts for a person holds no more than that person.

// The backend under test: it says who `api.caller` names, hands back its assertion, and hands over and forgets every
// public call it heard, with what the door said it checked.
const SERVER = `const heard = [];
export const activateServer = (api) => {
    api.routes.mount(async (request) => {
        const url = new URL(request.url);
        const caller = api.caller(request);
        if (url.pathname === "/who") {
            return Response.json({
                caller: caller === undefined ? null : { kind: caller.kind, email: caller.email ?? null, tier: caller.tier ?? null, folders: caller.folders ?? null, shop: caller.reaches("shop"), bank: caller.reaches("bank") },
                credentials: ["authorization", "cookie", "x-intentic-panel", "x-intentic-extension", "x-intentic-control"].filter((name) => request.headers.has(name)),
            });
        }
        if (url.pathname === "/assertion") {
            return Response.json({ assertion: caller?.assertion ?? null });
        }
        if (url.pathname === "/heard") {
            return Response.json(heard.splice(0));
        }
        return undefined;
    });
    api.publicRoutes.serve(async (request, verified) => {
        const url = new URL(request.url);
        if (url.searchParams.has("throws")) {
            throw new Error("ENOENT: /work/private/customers.json");
        }
        heard.push({ path: url.pathname, query: url.search, verified, body: request.method === "GET" ? null : await request.text(), authorization: request.headers.get("authorization") });
        return Response.json({ ok: true });
    });
};
`;

const LISTENER = {
    provider: "crashes",
    strangers: "report",
    events: [{ type: "report", label: "Reports" }],
    automation: { label: "Crashes", channel: { label: "Site", placeholder: "every site" }, starterPrompt: "A crash arrived." },
};

const MANIFEST = {
    publisher: "acme",
    name: "doors",
    version: "1.0.0",
    engines: { intentic: "^2.53.0" },
    server: "server.js",
    permissions: { daemon: ["POST /agent"] },
    contributes: {
        listener: LISTENER,
        publicRoutes: [
            { path: "stripe", methods: ["POST"], signature: { scheme: "stripe", secret: "STRIPE_SECRET" } },
            { path: "*/report", methods: ["POST"], automation: true, origins: "listed", key: true, dailyMax: 3 },
            { path: "*/keyed", methods: ["POST"], automation: true, origins: "listed", key: true, keyFromBrowsers: true },
            { path: "counted.js", methods: ["GET"], rate: 600, dailyMax: 2 },
            { path: "static.js", methods: ["GET"], rate: 600, dailyMax: "none" },
            { path: "*/solved", methods: ["POST"], automation: true, proofOfWork: true },
            { path: "open", methods: ["GET", "POST"], bodyMax: 16, rate: 2 },
            { path: "human", methods: ["POST"], turnstile: { secret: "TURNSTILE_SECRET" } },
            { path: "unset", methods: ["POST"], turnstile: { secret: "NO_SUCH_SECRET" } },
        ],
    },
};

const SIDE = { publisher: "acme", name: "side", version: "1.0.0", engines: { intentic: "^2.53.0" }, server: "server.js", contributes: { publicRoutes: [{ path: "*/note", methods: ["GET", "POST"] }] } };

const STRIPE_SECRET = "whsec_a-secret-only-the-sandbox-holds";
const TURNSTILE_SECRET = "0x4AAA-turnstile-secret-only-the-sandbox-holds";
const SITE = "https://shop.example";

const crashes = (id: string, enabled = true, keyFromBrowsers = false): AutomationRecord => ({
    id,
    trigger: { kind: "listener", provider: "crashes", allowedOrigins: [SITE], keyFromBrowsers },
    prompt: "Fix it.",
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled,
    runs: [],
});

// The people the authorizer knows: a collaborator fenced to the shop's area, a viewer, and nobody else.
const INTERN: ProvenCaller = { email: "intern@example.com", tier: "collaborator", areas: ["shop/"], methods: ["google"] };
const VIEWER: ProvenCaller = { email: "viewer@example.com", tier: "viewer", methods: ["google"] };
const people = new Map([
    ["Bearer intern", INTERN],
    ["intern@example.com", INTERN],
    ["Bearer viewer", VIEWER],
    ["viewer@example.com", VIEWER],
]);
const personOf = (key: string): ProvenCaller => {
    const person = people.get(key);
    if (person === undefined) {
        throw new Error("not on the roster");
    }
    return person;
};

// One sandbox for every test here: each has routes, automations and conversations of its own.
const specs = new Map<string, TurnSpec>();
const root = mkdtempSync(join(tmpdir(), "ext-doors-"));
// The test host's forwarded lines are noise unless it fails.
const quiet = unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined, error: console.error });
const backend = createExtensionBackend(() => svc, 0, quiet);
const svc: Services = services({
    workspace: workspacePaths(root),
    config: { ...testConfig, extensionsDir: "", historyRoot: `${root}-history` },
    extensionBackend: backend,
    capabilities: memoryCapabilitiesStore([{ id: "side-doors", kind: "extension", config: { url: "https://example.test/doors.git", ref: "a".repeat(40) } }]),
    automations: memoryAutomationsStore([crashes("bugs-1"), crashes("bugs-off", false), crashes("bugs-open", true, true)]),
    auth: {
        authorize: async (bearer: string) => personOf(`Bearer ${bearer}`),
        authorizeProven: async (proof) => personOf(proof.email),
    },
    async *agent(request) {
        specs.set(request.spec.conversationId ?? "", request.spec);
        yield { kind: "done" };
    },
    sandboxSettings: { get: async () => SandboxSettingsSchema.parse(setupsFromRoleLists({ "pipeline-fix": [{ provider: "claude", model: "claude-sonnet-4-6", effort: "low" }] })) },
});
const app = createApp(svc);
let token = "";
beforeAll(async () => {
    const dir = join(workspaceExtensionsRoot(root), "doors");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(MANIFEST));
    await writeFile(join(dir, "server.js"), SERVER);
    await approveExtension(svc.config.historyRoot, "acme.doors", ExtensionManifestSchema.parse(MANIFEST));
    // One installed from git beside it, under an id that is not the name its manifest carries.
    const installedDir = extensionDir(root, "side-doors");
    await mkdir(installedDir, { recursive: true });
    await writeFile(join(installedDir, "intentic-extension.json"), JSON.stringify(SIDE));
    await writeFile(join(installedDir, "server.js"), SERVER);
    await svc.sandboxSecrets.set("STRIPE_SECRET", STRIPE_SECRET);
    await svc.sandboxSecrets.set("TURNSTILE_SECRET", TURNSTILE_SECRET);
    await backend.start();
    const installed = (await installedExtensions(svc)).find((extension) => extension.id === "acme.doors");
    if (installed === undefined) {
        throw new Error("the extension under test did not install");
    }
    token = backend.grantFor(installed);
});
afterAll(() => backend.stop());

const at = (path: string, init: RequestInit = {}) => app.request(`http://sandbox.test/${path}`, init);
const door = (path: string, headers: Record<string, string> = {}, body = "{}") => at(`door/acme.doors/${path}`, { method: "POST", headers, body });
// What each of these calls answered, by its name.
const statuses = async (calls: Readonly<Record<string, () => Response | Promise<Response>>>): Promise<Record<string, number>> => {
    const answered: Record<string, number> = {};
    for (const [name, call] of Object.entries(calls)) {
        answered[name] = (await call()).status;
    }
    return answered;
};

const HeardSchema = z.array(z.object({ path: z.string(), query: z.string(), verified: z.record(z.string(), z.unknown()), body: z.string().nullable(), authorization: z.string().nullable() }));
const heard = async () => HeardSchema.parse(await (await at("x/acme.doors/heard", { headers: { authorization: "Bearer intern" } })).json());

const stripeSigned = (body: string, secret: string, signedAt = Math.floor(Date.now() / 1000)) => ({
    "content-type": "application/json",
    "stripe-signature": `t=${signedAt},v1=${createHmac("sha256", secret).update(`${signedAt}.${body}`).digest("hex")}`,
});

describe("a public route", () => {
    test("a call signed by the provider reaches the backend once, with what was checked; unsigned, forged, stale or replayed ones never do", async () => {
        const body = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
        expect(
            await statuses({
                unsigned: () => door("stripe", { "content-type": "application/json" }, body),
                forged: () => door("stripe", stripeSigned(body, "whsec_someone-elses-secret"), body),
                "changed on the way": () => door("stripe", stripeSigned(body, STRIPE_SECRET), body.replace("invoice.paid", "invoice.void")),
                "a capture replayed ten minutes on": () => door("stripe", stripeSigned(body, STRIPE_SECRET, Math.floor(Date.now() / 1000) - 600), body),
            }),
        ).toEqual({ unsigned: 401, forged: 401, "changed on the way": 401, "a capture replayed ten minutes on": 401 });
        expect(await heard()).toEqual([]);

        expect((await door("stripe", stripeSigned(body, STRIPE_SECRET), body)).status).toBe(200);
        // The provider retrying the same delivery, freshly signed: answered, and the backend does not hear it twice.
        expect(await (await door("stripe", stripeSigned(body, STRIPE_SECRET), body)).json()).toEqual({ ok: true, receipt: "duplicate" });
        expect(await heard()).toMatchObject([{ body, verified: { route: "stripe", signature: { scheme: "stripe", deliveryId: "evt_1" } } }]);
    });

    test("a handler that throws says nothing of why to the stranger who called", async () => {
        const answer = await at("door/acme.doors/static.js?throws=1");
        expect(answer.status).toBe(500);
        expect(await answer.json()).toEqual({ error: "this route failed" });
    });

    test("an automation's route admits a listed origin, or the automation's key from a caller with none, and nothing else", async () => {
        const key = await svc.doorTokens.ensure("intake", "bugs-1");
        expect(
            await statuses({
                "an unlisted site": () => door("bugs-1/report", { origin: "https://evil.example" }),
                "an unlisted site holding the key": () => door("bugs-1/report", { origin: "https://evil.example", authorization: `Bearer ${key}` }),
                "a guessed key": () => door("bugs-1/report", { authorization: "Bearer ik_guessed" }),
                nothing: () => door("bugs-1/report"),
                "no such automation": () => door("nobody/report", { origin: SITE }),
                "one switched off": () => door("bugs-off/report", { origin: SITE }),
            }),
        ).toEqual({ "an unlisted site": 403, "an unlisted site holding the key": 403, "a guessed key": 403, nothing: 403, "no such automation": 404, "one switched off": 409 });
        expect(await heard()).toEqual([]);

        expect((await door("bugs-1/report", { origin: SITE })).status).toBe(200);
        expect((await door(`bugs-1/report?key=${key}`)).status).toBe(200);
        // The key itself never reaches the backend.
        expect((await heard()).map(({ verified, query }) => ({ verified, query }))).toEqual([
            { verified: { route: "*/report", at: expect.any(Number), automationId: "bugs-1", origin: SITE }, query: "" },
            { verified: { route: "*/report", at: expect.any(Number), automationId: "bugs-1", keyed: true }, query: "" },
        ]);
        // The day's ceiling, per automation: three taken, the fourth refused before the backend.
        expect((await door("bugs-1/report", { origin: SITE })).status).toBe(200);
        expect((await door("bugs-1/report", { origin: SITE })).status).toBe(429);
        expect(await heard()).toHaveLength(1);
    });

    test("a key stands in for an unlisted browser only where the route declares keyFromBrowsers and the automation opts in", async () => {
        const keys = { closed: await svc.doorTokens.ensure("intake", "bugs-1"), open: await svc.doorTokens.ensure("intake", "bugs-open") };
        const origin = "https://mirror.example";
        expect(
            await statuses({
                "the automation never opted in": () => door(`bugs-1/keyed?key=${keys.closed}`, { origin }),
                "the route never declared it": () => door(`bugs-open/report?key=${keys.open}`, { origin }),
                "no key": () => door("bugs-open/keyed", { origin }),
                "another automation's key": () => door(`bugs-open/keyed?key=${keys.closed}`, { origin }),
            }),
        ).toEqual({ "the automation never opted in": 403, "the route never declared it": 403, "no key": 403, "another automation's key": 403 });
        expect(await heard()).toEqual([]);
        // Both said so, and the automation's own key came: the browser is in, its Origin and the key both said. A listed
        // site needs no key on that route either.
        expect((await door(`bugs-open/keyed?key=${keys.open}`, { origin })).status).toBe(200);
        expect((await door("bugs-open/keyed", { origin: SITE })).status).toBe(200);
        expect((await heard()).map((call) => call.verified)).toEqual([
            { route: "*/keyed", at: expect.any(Number), automationId: "bugs-open", origin, keyed: true },
            { route: "*/keyed", at: expect.any(Number), automationId: "bugs-open", origin: SITE },
        ]);
    });

    // (2026-12-31) An installed Visitor chat's own embed code, which names it as its manifest does, was a 404 on every site.
    test("an installed extension answers at its manifest's name as at its install id, with the rest of the path as it was sent", async () => {
        expect(await statuses({ "its manifest's name": () => at("door/acme.side/a%20b/note?after=2"), "its install id": () => at("door/side-doors/a%20b/note") })).toEqual({
            "its manifest's name": 200,
            "its install id": 200,
        });
        const calls = HeardSchema.parse(await (await at("x/side-doors/heard", { headers: { authorization: "Bearer intern" } })).json());
        expect(calls.map(({ path, query }) => ({ path, query }))).toEqual([
            { path: "/a%20b/note", query: "?after=2" },
            { path: "/a%20b/note", query: "" },
        ]);
    });

    test("a route asking for proof of work refuses a call without a solved challenge signed to its caller", async () => {
        const solved = await solve(await at("door/acme.doors/~challenge?caller=tab-1"));
        const from = (caller: string) => door("bugs-1/solved", { [PUBLIC_DOOR_POW_HEADER]: solved, [PUBLIC_DOOR_POW_CALLER_HEADER]: caller });
        expect(await statuses({ unsolved: () => door("bugs-1/solved"), "solved for another": () => from("tab-2") })).toEqual({ unsolved: 403, "solved for another": 403 });
        expect(await heard()).toEqual([]);
        expect((await from("tab-1")).status).toBe(200);
        expect(await heard()).toMatchObject([{ verified: { route: "*/solved", automationId: "bugs-1", proofOfWork: { caller: "tab-1" } } }]);
    });

    test("a route asking for Turnstile refuses a call without a token Cloudflare accepts under the sandbox's secret, which never reaches the backend", async () => {
        // Cloudflare's siteverify, stood in for: it passes only the one token it issued. Every other request (the door's
        // hop to the backend) goes through.
        const passThrough = globalThis.fetch;
        const asked: (string | null)[] = [];
        const siteverify = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            if (String(input) !== "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
                return passThrough(input, init);
            }
            const form = new URLSearchParams(String(init?.body));
            asked.push(form.get("response"));
            return Response.json({ success: form.get("secret") === TURNSTILE_SECRET && form.get("response") === "issued-token" });
        };
        const cloudflare = jest.spyOn(globalThis, "fetch").mockImplementation(Object.assign(siteverify, { preconnect: passThrough.preconnect }));
        try {
            expect(
                await statuses({
                    "no token": () => door("human"),
                    forged: () => door("human", { [PUBLIC_ROUTE_TURNSTILE_HEADER]: "forged-token" }),
                    // Refuses everyone rather than standing open, without asking Cloudflare.
                    "a secret the owner never set": () => door("unset", { [PUBLIC_ROUTE_TURNSTILE_HEADER]: "issued-token" }),
                }),
            ).toEqual({ "no token": 403, forged: 403, "a secret the owner never set": 403 });
            expect(asked).toEqual(["forged-token"]);
            expect(await heard()).toEqual([]);

            expect((await door("human", { [PUBLIC_ROUTE_TURNSTILE_HEADER]: "issued-token" })).status).toBe(200);
            const calls = await heard();
            expect(calls.map((call) => call.verified)).toEqual([{ route: "human", at: expect.any(Number), turnstile: true }]);
            expect(JSON.stringify(calls)).not.toContain(TURNSTILE_SECRET);
        } finally {
            cloudflare.mockRestore();
        }
    });

    test("its body ceiling, its minute, its day, an undeclared path or method, and the /x namespace are each closed to a stranger", async () => {
        const open = (ip: string, headers: Record<string, string> = {}) => () => at("door/acme.doors/open", { headers: { "cf-connecting-ip": ip, ...headers } });
        expect(
            await statuses({
                "past the body ceiling": () => door("open", {}, "x".repeat(17)),
                "an undeclared method": () => at("door/acme.doors/open", { method: "DELETE" }),
                "an undeclared path": () => at("door/acme.doors/undeclared"),
                "an extension that is not there": () => at("door/acme.nobody/open"),
                // The backend's own namespace stays behind sign-in.
                "/x": () => at("x/acme.doors/heard"),
                // Credentials a stranger sends never ride on into the backend.
                "a call": open("203.0.113.9", { authorization: "Bearer stolen" }),
                "the minute's last": open("203.0.113.9"),
                "past the minute": open("203.0.113.9"),
                "another caller's minute": open("198.51.100.7"),
            }),
        ).toEqual({
            "past the body ceiling": 413,
            "an undeclared method": 404,
            "an undeclared path": 404,
            "an extension that is not there": 404,
            "/x": 401,
            "a call": 200,
            "the minute's last": 200,
            "past the minute": 429,
            "another caller's minute": 200,
        });
        expect((await heard()).map((call) => call.authorization)).toEqual([null, null, null]);
        // Only a GET-only route may declare a day without a ceiling.
        const three = (path: string) => statuses({ first: () => at(path), second: () => at(path), third: () => at(path) });
        expect(await three("door/acme.doors/counted.js")).toEqual({ first: 200, second: 200, third: 429 });
        expect(await three("door/acme.doors/static.js")).toEqual({ first: 200, second: 200, third: 200 });
    });
});

describe("the caller on /x", () => {
    const assertionFor = async (bearer: string): Promise<string> =>
        z.object({ assertion: z.string() }).parse(await (await at("x/acme.doors/assertion", { headers: { authorization: bearer } })).json()).assertion;
    const run = (headers: Record<string, string>, conversationId: string, turn: object = {}) =>
        at("agent", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ prompt: "fix the failing build", conversationId, ...turn }) });

    test("a person's folders reach the backend, and no caller's credential does; a forged assertion is replaced", async () => {
        const forged = mintCallerAssertion({ config: { ...testConfig, connectToken: "elsewhere" } }, "acme.doors", { kind: "person", email: "owner@example.com", tier: "owner" }, undefined);
        const who = await at("x/acme.doors/who", { headers: { authorization: "Bearer intern", [EXTENSION_CALLER_HEADER]: forged } });
        expect(await who.json()).toEqual({
            caller: { kind: "person", email: "intern@example.com", tier: "collaborator", folders: ["shop"], shop: true, bank: false },
            credentials: [],
        });
        const panel = await at("x/acme.doors/who", { headers: { "x-intentic-panel": "panel-secret" } });
        expect(await panel.json()).toEqual({ caller: { kind: "panel", email: null, tier: null, folders: null, shop: true, bank: true }, credentials: [] });
    });

    test("POST /agent starts the turn as the person who pressed, inside their folders, and refuses every other way of carrying it", async () => {
        const intern = await assertionFor("Bearer intern");
        const minted = (from: Parameters<typeof mintCallerAssertion>[0], tier: "owner" | "collaborator", mintedAt?: number) =>
            mintCallerAssertion(from, "acme.doors", { kind: "person", email: "intern@example.com", tier }, ["google"], mintedAt);
        const viewer = await assertionFor("Bearer viewer");
        const refused = {
            "by-panel": { "x-intentic-panel": "panel-secret", [EXTENSION_CALLER_HEADER]: intern },
            "by-nobody": { [EXTENSION_CALLER_HEADER]: intern },
            tampered: { [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: `${intern}x` },
            elsewhere: { [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: minted({ config: { ...testConfig, connectToken: "another-sandbox" } }, "owner") },
            stale: { [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: minted(svc, "collaborator", Date.now() - 3 * 60_000) },
            // The route's floor holds a viewer back.
            "by-viewer": { [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: viewer },
        };
        expect(await statuses(Object.fromEntries(Object.entries(refused).map(([id, headers]) => [id, () => run(headers, id)])))).toEqual({
            "by-panel": 403,
            "by-nobody": 401,
            tampered: 401,
            elsewhere: 401,
            stale: 401,
            "by-viewer": 403,
        });
        expect(svc.agents.ids().filter((id) => id in refused)).toEqual([]);

        expect((await run({ [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: intern }, "as-intern")).status).toBe(200);
        await waitFor(
            () =>
                expect(svc.agents.entry("as-intern")).toMatchObject({
                    identity: { areas: ["shop/"], people: ["intern@example.com"], startedBy: "intern@example.com" },
                    social: { owner: { email: "intern@example.com" } },
                }),
            SETTLES,
        );
    });

    // (2026-12-14) The owner put the job on a setup; the extension naming another model, its knobs and an account on its
    // own is answered as usual and runs on the setup. The same pick carried by the person who pressed, or sent by a
    // person's own bearer, is theirs and stands.
    test("POST /agent runs an extension's own turn on its job's setup, whatever it named, and a person's pick as they picked it", async () => {
        const turn = { job: "pipeline-fix", agent: "claude", model: "claude-opus-4-8", effort: "max", account: "default", accountPicked: true };
        const pressed = { [EXTENSION_TOKEN_HEADER]: token, [EXTENSION_CALLER_HEADER]: await assertionFor("Bearer intern") };
        expect(
            await statuses({
                "on-its-own": () => run({ [EXTENSION_TOKEN_HEADER]: token }, "on-its-own", turn),
                pressed: () => run(pressed, "pressed", turn),
                "by-bearer": () => run({ authorization: "Bearer intern" }, "by-bearer", turn),
            }),
        ).toEqual({ "on-its-own": 200, pressed: 200, "by-bearer": 200 });

        const pick = { model: "claude-opus-4-8", effort: "max" };
        const ids = ["on-its-own", "pressed", "by-bearer"];
        await waitFor(() => expect(ids.map((id) => specs.get(id))).toMatchObject([{ model: "claude-sonnet-4-6", effort: "low" }, pick, pick]), SETTLES);
        // Both of the extension's openings are its runs of the job, which the board stacks by; a person's bearer is nobody's.
        const itsRun = { id: "acme.doors", job: "pipeline-fix" };
        expect(ids.map((id) => svc.agents.get(id)?.extension)).toEqual([itsRun, itsRun, undefined]);
    });
});
