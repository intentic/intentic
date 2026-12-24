import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { ExtensionAttemptSchema } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/headers";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { TurnSpec } from "../../agent/providers/agent-request.js";
import { createApp } from "../../app.js";
import type { ProvenCaller } from "../../auth/auth.js";
import { workspaceExtensionsRoot } from "../../capabilities/extension-dirs.js";
import { approveExtension } from "../../capabilities/extension-inventory/extension-approvals.js";
import { installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { memoryAreasStore } from "../../harness/route-stores.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { createExtensionBackend, type ExtensionBackend } from "../backend/backend-supervisor.js";
import { extensionConversations } from "../runtime/extension-conversations.js";
import { createProblems } from "./problems.js";
import { pressedFix, problemsDeps } from "./problems.routes.js";

/* `api.problems` end to end: an extension's real backend in a real host, its desk reaching the daemon's doors over HTTP. A
   press starts the turn as the person who pressed, held to their access; what is owed an agent is asked of the backend and
   started as the extension, on the model the owner put its job on. */

const running: (() => void)[] = [];
afterEach(() => {
    for (const stop of running.splice(0)) {
        stop();
    }
});

// Owed an agent on `flaky` alone; presses whatever it is asked to, as whoever asks.
const SERVER = `const problemOf = (id) => ({ id, title: "Fix " + id, brief: "the whole brief of " + id, nudge: "carry on", outside: "GitHub" });
export const activateServer = (api) => {
    const desk = api.problems.source({
        job: "nightly-fix",
        owed: async () => [{ id: "flaky", since: Date.now(), problem: async () => problemOf("flaky") }],
    });
    api.routes.mount(async (request) => {
        const { id, ...press } = JSON.parse(new URL(request.url).searchParams.get("ask"));
        return Response.json(await desk.start(problemOf(id), { as: api.caller(request), ...press }));
    });
};
`;

const manifestOf = (name: string, daemon: readonly string[]) => ({
    publisher: "acme",
    name,
    version: "1.0.0",
    engines: { intentic: "^2.92.0" },
    server: "server.js",
    permissions: { daemon },
    contributes: { modelRoles: [{ id: "nightly-fix", label: "Nightly fixes", explanation: "Fixes what broke overnight.", icon: "wrench", setup: "high" }] },
});

const DEV: ProvenCaller = { email: "dev@example.com", tier: "collaborator", areas: ["shop-area"], methods: ["google"] };
const VIEWER: ProvenCaller = { email: "viewer@example.com", tier: "viewer", methods: ["google"] };
const personOf = (key: string): ProvenCaller => {
    const person = [DEV, VIEWER].find(({ email }) => email === key);
    if (person === undefined) {
        throw new Error("not on the roster");
    }
    return person;
};

const harness = async (daemon: readonly string[] = ["POST /agent"]) => {
    const root = mkdtempSync(join(tmpdir(), "ext-problems-"));
    const history = `${root}-history`;
    const manifest = manifestOf("nightly", daemon);
    const dir = join(workspaceExtensionsRoot(root), "nightly");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "server.js"), SERVER);
    await approveExtension(history, "acme.nightly", ExtensionManifestSchema.parse(manifest));
    const specs = new Map<string, TurnSpec>();
    // The backend dials the daemon where it says it is; the daemon under test answers there.
    const server = Bun.serve({ port: 0, fetch: (request) => app.fetch(request) });
    running.push(() => void server.stop(true));
    const quiet = unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined, error: console.error });
    const backend: ExtensionBackend = createExtensionBackend(() => svc, server.port ?? 0, quiet);
    running.push(() => backend.stop());
    const svc = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, extensionsDir: "", historyRoot: history },
        extensionBackend: backend,
        areas: memoryAreasStore([{ id: "shop-area", folders: ["shop"] }]),
        auth: { authorize: async (bearer: string) => personOf(bearer), authorizeProven: async (proof) => personOf(proof.email) },
        async *agent(request) {
            specs.set(request.spec.conversationId ?? "", request.spec);
            yield { kind: "done" };
        },
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ modelSetups: [{ id: "high", pins: [{ provider: "claude", model: "claude-sonnet-4-6", effort: "low" }] }], roleSetups: { "nightly-fix": "high" } }) },
    });
    const app = createApp(svc);
    await backend.start();
    const installed = (await installedExtensions(svc)).find((extension) => extension.id === "acme.nightly");
    if (installed === undefined) {
        throw new Error("the extension under test did not install");
    }
    const press = async (bearer: string, body: object) => {
        const answered = await app.request(`http://sandbox.test/x/acme.nightly/press?ask=${encodeURIComponent(JSON.stringify(body))}`, { headers: { authorization: `Bearer ${bearer}` } });
        return ExtensionAttemptSchema.safeParse(await answered.json()).data;
    };
    return { svc, app, specs, press, history, token: backend.grantFor(installed) };
};

test("a press opens the attempt as whoever pressed, inside their areas, on the model they picked; the extension hears it as its own", async () => {
    const { svc, specs, press, history } = await harness();
    const pick = { agent: "claude", model: "claude-opus-4-8", effort: "max" };
    expect(await press("dev@example.com", { id: "broken-main", pick })).toEqual({ kind: "started", conversationId: "broken-main", attempt: 1 });
    await waitFor(
        () =>
            expect(svc.agents.entry("broken-main")).toMatchObject({
                identity: { areas: ["shop-area"], startedBy: "dev@example.com", extension: { id: "acme.nightly", job: "nightly-fix" } },
                social: { owner: { email: "dev@example.com" } },
            }),
        SETTLES,
    );
    await waitFor(() => expect(specs.get("broken-main")).toMatchObject({ model: "claude-opus-4-8", effort: "max" }), SETTLES);
    // Pressed for, so nothing of the day's unasked starts.
    expect((await extensionConversations(history))["broken-main"]).toEqual({ extension: "acme.nightly", at: expect.any(Number) });
});

test("somebody who may not start an agent is refused in words, before the attempt in place is touched", async () => {
    const { svc, press } = await harness();
    expect(await press("dev@example.com", { id: "broken-main" })).toMatchObject({ kind: "started" });
    await waitFor(() => expect(svc.agents.ids()).toEqual(["broken-main"]), SETTLES);
    expect(await press("viewer@example.com", { id: "broken-main", mode: "start-over" })).toMatchObject({ kind: "refused", reason: expect.any(String) });
    expect(svc.agents.entry("broken-main")?.archivedAt).toBeUndefined();
    expect(svc.agents.ids()).toEqual(["broken-main"]);
});

test("a failure the sandbox found itself gets one agent, as whoever pressed and inside their areas, on the model the job is on", async () => {
    const { svc, specs } = await harness();
    const press = pressedFix(svc);
    const by = (identity: ProvenCaller) => ({ headers: new Headers(), method: "POST", url: "/apps/fix", identity });
    const failure = { id: "app-fix-notes", title: "Fix Notes", brief: "Notes did not open", nudge: "Notes still does not open" };
    expect(await press(by(VIEWER), failure, "nightly-fix")).toMatchObject({ kind: "refused", reason: expect.any(String) });
    expect(svc.agents.ids()).toEqual([]);
    expect(await press(by(DEV), failure, "nightly-fix")).toEqual({ kind: "started", conversationId: "app-fix-notes", attempt: 1 });
    await waitFor(() => expect(specs.get("app-fix-notes")).toMatchObject({ model: "claude-sonnet-4-6", prompt: expect.stringContaining("Notes did not open") }), SETTLES);
    expect(svc.agents.entry("app-fix-notes")?.identity).toMatchObject({ areas: ["shop-area"], startedBy: "dev@example.com" });
    // Pressed again once it ended without settling it: the same conversation carries on.
    await waitFor(() => expect(svc.conversations.running("app-fix-notes")).toBe(false), SETTLES);
    expect(await press(by(DEV), failure, "nightly-fix")).toEqual({ kind: "started", conversationId: "app-fix-notes", attempt: 1 });
    await waitFor(() => expect(specs.get("app-fix-notes")?.prompt).toContain("Notes still does not open"), SETTLES);
    expect(svc.agents.ids()).toEqual(["app-fix-notes"]);
});

test("an extension that did not declare POST /agent puts no agent on anything, by its desk or at the door", async () => {
    const { svc, app, press, token } = await harness([]);
    expect(await press("dev@example.com", { id: "broken-main" })).toBeUndefined();
    const at = (door: string, body: object) => app.request(`http://sandbox.test/extension/problems/${door}`, { method: "POST", headers: { [EXTENSION_TOKEN_HEADER]: token, "content-type": "application/json" }, body: JSON.stringify(body) });
    // Neither one it asks for, nor one it says is owed.
    for (const asked of [await at("attempts", { job: "nightly-fix", problem: { id: "broken-main", title: "t", brief: "b", nudge: "n" } }), await at("owed", { job: "nightly-fix" })]) {
        expect([asked.status, await asked.json()]).toEqual([403, { error: expect.stringContaining(`did not declare "POST /agent"`) }]);
    }
    // Anybody else's credential is no extension's.
    expect((await app.request("http://sandbox.test/extension/problems/owed", { method: "POST", headers: { authorization: "Bearer dev@example.com", "content-type": "application/json" }, body: `{"job":"nightly-fix"}` })).status).toBe(403);
    expect(svc.agents.ids()).toEqual([]);
});

test("what the backend is owed an agent on starts as the extension, on its job's setup, marked as nobody's press; asked again it starts nothing more", async () => {
    const { svc, specs, history } = await harness();
    // The daemon's own wiring, a pass asked for by hand rather than ten seconds after the source spoke.
    const problems = createProblems({ ...problemsDeps(svc), passDelayMs: 60_000 });
    problems.owedChanged({ id: "acme.nightly", extension: "acme.nightly", job: "nightly-fix" });
    await problems.pass();
    await waitFor(() => expect(specs.get("flaky")).toMatchObject({ model: "claude-sonnet-4-6", effort: "low" }), SETTLES);
    const entry = svc.agents.entry("flaky");
    expect(entry?.identity).toMatchObject({ extension: { id: "acme.nightly", job: "nightly-fix" } });
    expect(entry?.social.owner).toBeUndefined();
    expect((await extensionConversations(history))["flaky"]).toEqual({ extension: "acme.nightly", at: expect.any(Number), unasked: true });
    await problems.pass();
    expect(svc.agents.ids()).toEqual(["flaky"]);
});
