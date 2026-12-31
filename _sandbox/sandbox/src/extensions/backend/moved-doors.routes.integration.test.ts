import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { z } from "zod";
import { createApp } from "../../app.js";
import type { AutomationRecord } from "../../automations/automations-store.js";
import { memoryAutomationsStore } from "../../automations/automations-slice.testing.js";
import { approveExtension } from "../../capabilities/extension-inventory/extension-approvals.js";
import { workspaceExtensionsRoot } from "../../capabilities/extension-dirs.js";
import type { InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { createExtensionBackend } from "./backend-supervisor.js";
import { doorExtension } from "./public-door.routes.js";
import { solve } from "./public-door.testing.js";

// The public paths the bug intake and the Visitor chat had before they moved onto their extensions' doors (2026-11-26),
// as a customer's page or an app built against the old script still calls them: each must reach the extension's own route
// through the door's protections, with the key and the proof of work an old script put in the body moved to where the
// door reads them, and with the extension off, say so rather than answer as if nothing were there.

// Stands in for either extension's backend: hands over and forgets each public call it heard (its path under /door/<id>)
// with what the door said it checked, and answers a chat's message as a stream, as the real one streams the agent's words.
const SERVER = `const heard = [];
export const activateServer = (api) => {
    api.routes.mount(async (request) => (new URL(request.url).pathname === "/heard" ? Response.json(heard.splice(0)) : undefined));
    api.publicRoutes.serve(async (request, verified) => {
        const url = new URL(request.url);
        heard.push({ path: url.pathname, query: url.search, verified, body: request.method === "GET" ? null : JSON.parse(await request.text()) });
        if (url.pathname.endsWith(".js")) {
            return new Response("/* " + url.pathname + " */", { headers: { "content-type": "application/javascript" } });
        }
        if (url.pathname.endsWith("/message")) {
            const frames = ["event: delta\\ndata: Hel\\n\\n", "event: delta\\ndata: lo\\n\\n", "event: done\\ndata: \\n\\n"];
            const body = new ReadableStream({ pull: (controller) => (frames.length > 0 ? controller.enqueue(new TextEncoder().encode(frames.shift())) : controller.close()) });
            return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        return Response.json({ ok: true, id: "4f3a" });
    });
};
`;

const manifestOf = (name: string, provider: string, strangers: string, publicRoutes: readonly object[]) => ({
    publisher: "intentic",
    name,
    version: "2.0.0",
    engines: { intentic: "^2.53.0" },
    server: "server.js",
    contributes: {
        listener: {
            provider,
            strangers,
            events: [{ type: "message", label: "Messages" }],
            automation: { label: name, channel: { label: "Site", placeholder: "every site" }, starterPrompt: "Something arrived." },
        },
        publicRoutes,
    },
});

const listed = { methods: ["POST"], automation: true, origins: "listed" };
const MANIFESTS = [
    manifestOf("issues", "issues", "report", [
        { path: "sdk.js", methods: ["GET"] },
        { path: "*/config", methods: ["GET"], automation: true },
        { path: "*/report", ...listed, key: true },
        { path: "*/written", ...listed, key: true, proofOfWork: true },
    ]),
    manifestOf("visitor-chat", "webchat", "visitor", [
        { path: "widget.js", methods: ["GET"], dailyMax: "none" },
        { path: "*/config", methods: ["GET"], automation: true, dailyMax: "none" },
        { path: "*/message", ...listed },
        { path: "*/proven", ...listed, proofOfWork: true },
        { path: "*/messages", methods: ["GET"], automation: true, origins: "listed", dailyMax: "none" },
    ]),
];

const SITE = "https://shop.example";
const listening = (id: string, provider: string): AutomationRecord => ({
    id,
    trigger: { kind: "listener", provider, allowedOrigins: [SITE] },
    prompt: "Fix it.",
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled: true,
    runs: [],
});

const sandboxWith = async (manifests: readonly (typeof MANIFESTS)[number][]) => {
    const root = mkdtempSync(join(tmpdir(), "moved-doors-"));
    const history = `${root}-history`;
    for (const manifest of manifests) {
        const dir = join(workspaceExtensionsRoot(root), manifest.name);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(manifest));
        await writeFile(join(dir, "server.js"), SERVER);
        await approveExtension(history, `intentic.${manifest.name}`, ExtensionManifestSchema.parse(manifest));
    }
    const quiet = unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined, error: console.error });
    const backend = createExtensionBackend(() => svc, 0, quiet);
    const svc = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, extensionsDir: "", historyRoot: history },
        extensionBackend: backend,
        automations: memoryAutomationsStore([listening("bugs", "issues"), listening("chat", "webchat")]),
    });
    await backend.start();
    const app = createApp(svc);
    const at = (path: string, headers: Record<string, string> = {}) => app.request(`http://sandbox.test${path}`, { headers });
    return {
        svc,
        at,
        post: (path: string, body: object, headers: Record<string, string> = {}) =>
            app.request(`http://sandbox.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
        heard: async (extension: string) =>
            z.array(z.object({ path: z.string(), query: z.string(), verified: z.record(z.string(), z.unknown()), body: z.unknown() })).parse(await (await at(`/x/intentic.${extension}/heard`)).json()),
        stop: () => backend.stop(),
    };
};

const REPORT = { kind: "crash", message: "TypeError: x is not a function" };

describe("with both extensions on", () => {
    let sandbox: Awaited<ReturnType<typeof sandboxWith>>;
    beforeAll(async () => {
        sandbox = await sandboxWith(MANIFESTS);
    });
    afterAll(() => sandbox.stop());

    test("the old scripts, settings and poll reach the extension's own routes, a browser's origin carried", async () => {
        for (const path of ["/intake/sdk.js", "/webchat/widget.js"]) {
            expect(await (await sandbox.at(path)).text()).toBe(`/* /${path.split("/").at(-1)} */`);
        }
        for (const path of ["/intake/bugs/config", "/webchat/chat/config", "/webchat/chat/messages?conversation=c1&after=2"]) {
            expect({ path, status: (await sandbox.at(path, { origin: SITE })).status }).toEqual({ path, status: 200 });
        }
        const calls = [...(await sandbox.heard("issues")), ...(await sandbox.heard("visitor-chat"))];
        expect(calls.map((call) => [call.path, call.query, call.verified["route"], call.verified["origin"] ?? null])).toEqual([
            ["/sdk.js", "", "sdk.js", null],
            ["/bugs/config", "", "*/config", SITE],
            ["/widget.js", "", "widget.js", null],
            ["/chat/config", "", "*/config", SITE],
            ["/chat/messages", "?conversation=c1&after=2", "*/messages", SITE],
        ]);
    });

    test("an old SDK's report reaches the report route, its key moved out of the body to where the door checks it", async () => {
        const key = await sandbox.svc.doorTokens.ensure("intake", "bugs");
        const send = (clientId: string, withKey: string | undefined, headers = {}) => sandbox.post("/intake/bugs/report", { report: REPORT, clientId, key: withKey }, headers);

        // An app with no origin and a wrong key, and a browser off the list, are refused by the door before the backend.
        expect((await send("app-1", "ik_guessed")).status).toBe(403);
        expect((await send("tab-1", undefined, { origin: "https://evil.example" })).status).toBe(403);
        expect(await sandbox.heard("issues")).toEqual([]);

        expect(await (await send("app-1", key)).json()).toEqual({ ok: true, id: "4f3a" });
        expect((await send("tab-1", undefined, { origin: SITE })).status).toBe(200);
        // The key reaches the backend in neither the query nor the body.
        expect(await sandbox.heard("issues")).toEqual([
            { path: "/bugs/report", query: "", verified: { route: "*/report", at: expect.any(Number), automationId: "bugs", keyed: true }, body: { report: REPORT, clientId: "app-1" } },
            { path: "/bugs/report", query: "", verified: { route: "*/report", at: expect.any(Number), automationId: "bugs", origin: SITE }, body: { report: REPORT, clientId: "tab-1" } },
        ]);
    });

    test("an old widget's message streams its answer back through the door, unbuffered and in order", async () => {
        const send = (origin: string) => sandbox.post("/webchat/chat/message", { conversationId: "c1", content: "hi" }, { origin });
        expect((await send("https://evil.example")).status).toBe(403);
        const answer = await send(SITE);
        expect(["content-type", "access-control-allow-origin"].map((name) => answer.headers.get(name))).toEqual([expect.stringContaining("text/event-stream"), SITE]);
        expect(await answer.text()).toBe("event: delta\ndata: Hel\n\nevent: delta\ndata: lo\n\nevent: done\ndata: \n\n");
        expect(await sandbox.heard("visitor-chat")).toMatchObject([{ path: "/chat/message", verified: { route: "*/message" }, body: { conversationId: "c1", content: "hi" } }]);
    });

    test.each([
        ["report", "issues", "/intake/bugs/report", "/intake/bugs/challenge?client=one", (clientId: string) => ({ report: REPORT, clientId }), "/bugs/written"],
        ["first message", "visitor-chat", "/webchat/chat/message", "/webchat/chat/challenge?conversation=one", (conversationId: string) => ({ conversationId, content: "hi" }), "/chat/proven"],
    ])("an old %s with its proof of work reaches the route that checks one, the proof bound to whom it was solved for", async (_what, extension, path, challenge, bodyOf, route) => {
        const powNonce = await solve(await sandbox.at(challenge, { origin: SITE }));
        const send = (caller: string) => sandbox.post(path, { ...bodyOf(caller), powNonce }, { origin: SITE });
        expect((await send("another")).status).toBe(403);
        expect((await send("one")).status).toBe(200);
        expect(await sandbox.heard(extension)).toMatchObject([{ path: route, verified: { proofOfWork: { caller: "one" } }, body: bodyOf("one") }]);
    });

    test("a body the old script could not have sent is refused, whatever its size", async () => {
        for (const path of ["/intake/bugs/report", "/webchat/chat/message"]) {
            expect([path, (await sandbox.post(path, { nonsense: true }, { origin: SITE })).status, (await sandbox.post(path, { text: "x".repeat(4_000_000) }, { origin: SITE })).status]).toEqual([path, 400, 413]);
        }
    });
});

test("with the extension not on, the old paths say so where the page's owner looks", async () => {
    const sandbox = await sandboxWith([]);
    for (const [script, post, body, sentence] of [
        ["/intake/sdk.js", "/intake/bugs/report", { report: REPORT, clientId: "tab-1" }, "bug reports now arrive through the Issues extension, which this sandbox does not have switched on"],
        ["/webchat/widget.js", "/webchat/chat/message", { conversationId: "c1", content: "hi" }, "the Visitor chat is now an extension, which this sandbox does not have switched on"],
    ] as const) {
        const loaded = await sandbox.at(script);
        expect([loaded.status, loaded.headers.get("content-type")]).toEqual([404, expect.stringContaining("javascript")]);
        expect(await loaded.text()).toBe(`console.error(${JSON.stringify(`[intentic] ${sentence}`)});`);
        const posted = await sandbox.post(post, body, { origin: SITE });
        expect([posted.status, await posted.json()]).toEqual([404, { error: sentence }]);
    }
});

// (2026-12-14) A registry install's id is its capability entry's, while a snippet a customer pasted names its manifest's.
test("a door path names the install whose own id it is, else the one whose manifest it names", () => {
    const installedAs = (id: string, publisher: string, name: string): InstalledExtension => ({
        id,
        dir: `/x/${id}`,
        manifest: ExtensionManifestSchema.parse({ publisher, name, version: "1.0.0", engines: { intentic: "^2.0.0" } }),
        source: "installed",
        enabled: true,
    });
    const named = installedAs("intentic-visitor-chat", "intentic", "visitor-chat");
    const exact = installedAs("intentic.visitor-chat", "acme", "chat");
    expect(doorExtension([named], "intentic.visitor-chat")).toBe(named);
    expect(doorExtension([named, exact], "intentic.visitor-chat")).toBe(exact);
    expect(doorExtension([named], "intentic.issues")).toBeUndefined();
    // PostHog keeps posting its alerts where it was told to before Product health became Problems.
    const problems = installedAs("intentic.problems", "intentic", "problems");
    expect(doorExtension([problems], "intentic.product-health")).toBe(problems);
});
