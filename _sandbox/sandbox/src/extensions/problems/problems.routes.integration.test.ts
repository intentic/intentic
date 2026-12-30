import { mkdtempSync } from "node:fs";
import { contextAs } from "../../app-env.js";
import { personActor } from "../../auth/actor.js";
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
import { services } from "../../harness/route-services.testing.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { createExtensionBackend, type ExtensionBackend } from "../backend/backend-supervisor.js";
import { writeExtension } from "../extensions-slice.testing.js";
import { extensionConversations } from "../runtime/extension-conversations.js";
import { everyFindingAtOnce } from "./findings-slice.testing.js";
import { createProblems } from "./problems.js";
import { pressedFix, problemsDeps } from "./problems.routes.js";

/* `api.problems` end to end: an extension's real backend in a real host, its desk reaching the daemon's doors over HTTP. A
   press starts the turn as the person who pressed, held to their access; what is owed an agent is asked of the backend and
   started as the extension, on the model the owner put its job on. */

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

const DEV: ProvenCaller = { email: "dev@example.com", tier: "collaborator", areas: ["shop/"], methods: ["google"] };
const VIEWER: ProvenCaller = { email: "viewer@example.com", tier: "viewer", methods: ["google"] };
const personOf = (key: string): ProvenCaller => {
    const person = [DEV, VIEWER].find(({ email }) => email === key);
    if (person === undefined) {
        throw new Error("not on the roster");
    }
    return person;
};

// One daemon and one backend host for the file: `nightly`, which may start agents, and `quiet`, the same extension
// without the declaration.
const daemon = async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-problems-"));
    const history = `${root}-history`;
    for (const [name, permissions] of [["nightly", ["POST /agent"]], ["quiet", []]] as const) {
        const manifest = manifestOf(name, permissions);
        writeExtension(join(workspaceExtensionsRoot(root), name), manifest, { "server.js": SERVER });
        await approveExtension(history, `acme.${name}`, ExtensionManifestSchema.parse(manifest));
    }
    const specs = new Map<string, TurnSpec>();
    // The backend dials the daemon where it says it is; the daemon under test answers there.
    const server = Bun.serve({ port: 0, fetch: (request) => app.fetch(request) });
    const quiet = unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined, error: console.error });
    const backend: ExtensionBackend = createExtensionBackend(() => svc, server.port ?? 0, quiet);
    const svc = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, extensionsDir: "", historyRoot: history },
        extensionBackend: backend,
        auth: { authorize: async (bearer: string) => personOf(bearer), authorizeProven: async (proof) => personOf(proof.email) },
        async *agent(request) {
            specs.set(request.spec.conversationId ?? "", request.spec);
            yield { kind: "done" };
        },
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ modelSetups: [{ id: "high", pins: [{ provider: "claude", model: "claude-sonnet-4-6", effort: "low" }] }], roleSetups: { "nightly-fix": "high" } }) },
    });
    const app = createApp(svc);
    await backend.start();
    const press = async (bearer: string, body: object, extension = "acme.nightly") => {
        const answered = await app.request(`http://sandbox.test/x/${extension}/press?ask=${encodeURIComponent(JSON.stringify(body))}`, { headers: { authorization: `Bearer ${bearer}` } });
        return ExtensionAttemptSchema.safeParse(await answered.json()).data;
    };
    const stop = (): void => {
        backend.stop();
        void server.stop(true);
    };
    return { svc, app, specs, press, history, backend, stop };
};

// Who is on the board, whatever the order: `ids` runs by last write, and an earlier test's turn still settling moves its own.
const agentsOf = (svc: Services): string[] => svc.agents.ids().toSorted();

let world: Awaited<ReturnType<typeof daemon>>;
beforeAll(async () => {
    world = await daemon();
});
afterAll(() => world.stop());

test("a press opens the attempt as whoever pressed, inside their folders, on the model they picked; the extension hears it as its own", async () => {
    const { svc, specs, press, history } = world;
    const pick = { agent: "claude", model: "claude-opus-4-8", effort: "max" };
    expect(await press("dev@example.com", { id: "broken-main", pick })).toEqual({ kind: "started", conversationId: "broken-main", attempt: 1 });
    await waitFor(
        () =>
            expect(svc.agents.entry("broken-main")).toMatchObject({
                identity: { areas: ["shop/"], startedBy: "dev@example.com", extension: { id: "acme.nightly", job: "nightly-fix" } },
                social: { owner: { email: "dev@example.com" } },
            }),
        SETTLES,
    );
    await waitFor(() => expect(specs.get("broken-main")).toMatchObject({ model: "claude-opus-4-8", effort: "max" }), SETTLES);
    // Pressed for, so nothing of the day's unasked starts.
    expect((await extensionConversations(history))["broken-main"]).toEqual({ extension: "acme.nightly", at: expect.any(Number) });

    // Somebody who may not start an agent is refused in words, before the attempt in place is touched.
    expect(await press("viewer@example.com", { id: "broken-main", mode: "start-over" })).toMatchObject({ kind: "refused", reason: expect.any(String) });
    expect(svc.agents.entry("broken-main")?.archivedAt).toBeUndefined();
    expect(svc.agents.ids()).toEqual(["broken-main"]);
});

test("a failure the sandbox found itself gets one agent, as whoever pressed and inside their folders, on the model the job is on", async () => {
    const { svc, specs } = world;
    const press = pressedFix(svc);
    const by = (person: ProvenCaller) => contextAs(personActor(person), { headers: new Headers(), method: "POST", url: "/apps/fix" });
    const failure = { id: "app-fix-notes", title: "Fix Notes", brief: "Notes did not open", nudge: "Notes still does not open" };
    expect(await press(by(VIEWER), failure, "nightly-fix")).toMatchObject({ kind: "refused", reason: expect.any(String) });
    expect(svc.agents.ids()).not.toContain("app-fix-notes");
    expect(await press(by(DEV), failure, "nightly-fix")).toEqual({ kind: "started", conversationId: "app-fix-notes", attempt: 1 });
    await waitFor(() => expect(specs.get("app-fix-notes")).toMatchObject({ model: "claude-sonnet-4-6", prompt: expect.stringContaining("Notes did not open") }), SETTLES);
    expect(svc.agents.entry("app-fix-notes")?.identity).toMatchObject({ areas: ["shop/"], startedBy: "dev@example.com" });
    // Pressed again once it ended without settling it: the same conversation carries on.
    await waitFor(() => expect(svc.conversations.running("app-fix-notes")).toBe(false), SETTLES);
    expect(await press(by(DEV), failure, "nightly-fix")).toEqual({ kind: "started", conversationId: "app-fix-notes", attempt: 1 });
    await waitFor(() => expect(specs.get("app-fix-notes")?.prompt).toContain("Notes still does not open"), SETTLES);
    expect(svc.agents.ids().filter((id) => id.startsWith("app-fix"))).toEqual(["app-fix-notes"]);
    // Another failure, pressed with another model on the button.
    const other = { ...failure, id: "app-fix-maps" };
    expect(await press(by(DEV), other, "nightly-fix", { pick: { agent: "claude", model: "claude-opus-4-8", effort: "max", thinking: true } })).toMatchObject({ kind: "started" });
    await waitFor(() => expect(specs.get("app-fix-maps")).toMatchObject({ model: "claude-opus-4-8", effort: "max" }), SETTLES);
});

test("an extension that did not declare POST /agent puts no agent on anything, by its desk or at the door", async () => {
    const { svc, app, press, backend } = world;
    const quiet = (await installedExtensions(svc)).find(({ id }) => id === "acme.quiet");
    if (quiet === undefined) {
        throw new Error("the undeclared extension did not install");
    }
    const token = backend.grantFor(quiet);
    const before = agentsOf(svc);
    expect(await press("dev@example.com", { id: "never" }, "acme.quiet")).toBeUndefined();
    const at = (door: string, body: object) => app.request(`http://sandbox.test/extension/problems/${door}`, { method: "POST", headers: { [EXTENSION_TOKEN_HEADER]: token, "content-type": "application/json" }, body: JSON.stringify(body) });
    // Neither one it asks for, nor one it says is owed.
    for (const asked of [await at("attempts", { job: "nightly-fix", problem: { id: "never", title: "t", brief: "b", nudge: "n" } }), await at("owed", { job: "nightly-fix" })]) {
        expect([asked.status, await asked.json()]).toEqual([403, { error: expect.stringContaining(`did not declare "POST /agent"`) }]);
    }
    // Anybody else's credential is no extension's.
    expect((await app.request("http://sandbox.test/extension/problems/owed", { method: "POST", headers: { authorization: "Bearer dev@example.com", "content-type": "application/json" }, body: `{"job":"nightly-fix"}` })).status).toBe(403);
    expect(agentsOf(svc)).toEqual(before);
});

test("what the backend is owed an agent on starts as the extension, on its job's setup, marked as nobody's press; asked again it starts nothing more", async () => {
    const { svc, specs, history } = world;
    // The daemon's own wiring, a pass asked for by hand rather than ten seconds after the source spoke.
    const problems = createProblems({ ...problemsDeps(svc), night: everyFindingAtOnce(), passDelayMs: 60_000 });
    problems.owedChanged({ id: "acme.nightly", extension: "acme.nightly", job: "nightly-fix" });
    await problems.pass();
    await waitFor(() => expect(specs.get("flaky")).toMatchObject({ model: "claude-sonnet-4-6", effort: "low" }), SETTLES);
    const entry = svc.agents.entry("flaky");
    expect(entry?.identity).toMatchObject({ extension: { id: "acme.nightly", job: "nightly-fix" } });
    expect(entry?.social.owner).toBeUndefined();
    expect((await extensionConversations(history))["flaky"]).toEqual({ extension: "acme.nightly", at: expect.any(Number), unasked: true });
    const before = agentsOf(svc);
    await problems.pass();
    expect(agentsOf(svc)).toEqual(before);
});
