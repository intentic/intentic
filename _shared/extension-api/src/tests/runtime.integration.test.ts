import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rename } from "@intentic/sandbox-contract/documents";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import { connectExtensionProcess, createDaemonApi } from "../runtime.js";
import type { ExtensionServerApi, ServerActivation, StoredJson } from "../server.js";
import { type FakeExtension, fakeExtensionApi } from "../testing.js";

// The backend api as a server bundle and a process both get it (runtime.ts), driven through the SDK's own fake daemon
// (testing.ts), which judges every call by the reach rule the daemon's grant applies.

const opened: FakeExtension[] = [];
const fake = async (options: Parameters<typeof fakeExtensionApi>[0]): Promise<FakeExtension> => {
    const made = await fakeExtensionApi(options);
    opened.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(opened.splice(0).map((each) => each.dispose()));
});

const manifest = { publisher: "acme", name: "probe", permissions: { daemon: ["GET /ports"] } };

test("a call the manifest declares reaches the daemon, and one it does not is refused there", async () => {
    const extension = await fake({ manifest, daemon: () => Response.json({ ports: [] }) });
    expect((await extension.api.daemon.request("/ports")).status).toBe(200);
    expect((await extension.api.daemon.request("/agents")).status).toBe(403);
    expect(extension.calls).toEqual([
        { line: "GET /ports", admitted: true },
        { line: "GET /agents", admitted: false },
    ]);
});

test("a JSON call sends a caller's body as JSON, and a refusal quotes one bounded line of the daemon's words", async () => {
    const sent: (string | null)[] = [];
    const extension = await fake({
        manifest: { ...manifest, permissions: { daemon: ["GET /ports", "POST /ports"] } },
        daemon: (request) => {
            sent.push(request.headers.get("content-type"));
            return request.method === "POST" ? Response.json({ ok: true }) : new Response(`nope ${"x".repeat(2000)}`, { status: 500 });
        },
    });
    expect(await extension.api.daemon.json<{ ok: boolean }>("/ports", { method: "POST", body: JSON.stringify({ port: 1 }) })).toEqual({ ok: true });
    expect(sent).toEqual(["application/json"]);
    const failure = await extension.api.daemon.json("/ports").catch((error: unknown) => error);
    expect(String(failure)).toMatch(/^Error: daemon answered 500 for GET \/ports: nope x+…$/);
    expect(String(failure).length).toBeLessThan(400);
});

// Node's fetch gives up on an answer after five minutes of its own (2027-01-01: deploys of seven were written down as
// failed), so a call that says it is patient must not go through it.
test("a patient call reaches the daemon without the global fetch, whole, and ends at its signal alone", async () => {
    const sent: { readonly token: boolean; readonly type: string | null; readonly body: string }[] = [];
    const server = Bun.serve({
        port: 0,
        fetch: async (request) => {
            sent.push({ token: request.headers.get("x-intentic-extension") === "minted", type: request.headers.get("content-type"), body: await request.text() });
            return new URL(request.url).pathname === "/never" ? await new Promise<Response>(() => undefined) : Response.json({ message: "no" }, { status: 422 });
        },
    });
    stubGlobal("fetch", async () => {
        throw new TypeError("fetch failed");
    });
    try {
        const daemon = createDaemonApi({ url: `http://127.0.0.1:${String(server.port)}`, token: "minted", id: "acme.probe", permissions: [] });
        const post = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "zażółć" }), patient: true };
        const answer = await daemon.request("/deploy", { ...post, signal: AbortSignal.timeout(5_000) });
        expect([answer.status, await answer.json()]).toEqual([422, { message: "no" }]);
        expect(sent).toEqual([{ token: true, type: "application/json", body: post.body }]);
        await expect(daemon.request("/never", { ...post, signal: AbortSignal.timeout(50) })).rejects.toThrow();
        await expect(daemon.request("/deploy", post)).rejects.toThrow(/its signal alone/);
        expect(sent).toHaveLength(2);
    } finally {
        unstubAllGlobals();
        await server.stop(true);
    }
});

test("a typed call outside permissions.daemon is refused before anything is sent", async () => {
    const extension = await fake({ manifest });
    await expect(extension.api.daemon.rpc.extensions.settings({ id: "acme.probe" })).rejects.toThrow(/declare it in permissions\.daemon/);
    expect(extension.calls).toEqual([]);
});

test("a fire reaches the handler registered last, and letting go of an earlier one does not unhook it", async () => {
    const extension = await fake({ manifest: { ...manifest, permissions: { fires: ["digest"] } } });
    const heard: string[] = [];
    const earlier = extension.api.automations.onFire("digest", async () => void heard.push("earlier"));
    extension.api.automations.onFire("digest", async () => void heard.push("later"));
    earlier.dispose();
    await extension.fire("digest");
    expect(heard).toEqual(["later"]);
    expect(() => extension.api.automations.onFire("sweep", async () => undefined)).toThrow(/permissions\.fires/);
});

test("its own settings and event stream need no declaration, and a change names the keys that moved", async () => {
    const extension = await fake({ manifest: { publisher: "acme", name: "quiet" }, settings: { engine: "browser", autoStart: false } });
    expect(await extension.api.settings.get()).toEqual({ engine: "browser", autoStart: false });
    const heard: (readonly string[])[] = [];
    const subscription = extension.api.settings.onDidChange((keys) => heard.push(keys));
    extension.setSettings({ engine: "server", autoStart: false });
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard).toEqual([["engine"]]);
    expect(await extension.api.settings.get()).toEqual({ engine: "server", autoStart: false });
    subscription.dispose();
    expect(extension.calls.every((call) => call.admitted)).toBe(true);
});

test("workspace changes arrive as the daemon frames them, and a listener that throws does not stop the rest", async () => {
    const extension = await fake({ manifest });
    const files: (readonly string[])[] = [];
    const refs: (readonly string[])[] = [];
    extension.api.workspace.onDidChangeFiles(() => {
        throw new Error("boom");
    });
    extension.api.workspace.onDidChangeFiles((paths) => files.push(paths));
    extension.api.workspace.onDidChangeRefs((repos) => refs.push(repos));
    extension.emit({ kind: "files", paths: ["src/a.ts"] });
    extension.emit({ kind: "refs", repos: ["app"] });
    await waitFor(() => {
        expect(files).toHaveLength(1);
        expect(refs).toHaveLength(1);
    });
    expect(files).toEqual([["src/a.ts"]]);
    expect(refs).toEqual([["app"]]);
    expect(extension.logs.some((line) => line.includes("a files listener threw: boom"))).toBe(true);
});

const MarksSchema = z.object({ lastUid: z.number() });
type Marks = z.infer<typeof MarksSchema>;
const parseMarks = (raw: StoredJson): Marks | undefined => MarksSchema.safeParse(raw).data;

test("a document reads an older shape through its conversions and keeps what a newer version wrote", async () => {
    const extension = await fake({ manifest });
    const file = join(extension.api.stateDir, "marks.json");
    await writeFile(file, JSON.stringify({ uid: 7, addedLater: "kept" }));
    const marks = extension.api.document("marks.json", { parse: parseMarks, fallback: () => ({ lastUid: 0 }), history: [rename("uid", "lastUid")] });
    expect(await marks.read()).toEqual({ lastUid: 7 });
    expect(await marks.update((current) => ({ lastUid: current.lastUid + 1 }))).toEqual({ lastUid: 8 });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ lastUid: 8, addedLater: "kept" });
});

test("a document this version cannot read is left as it is rather than written over", async () => {
    const extension = await fake({ manifest });
    const file = join(extension.api.stateDir, "marks.json");
    const marks = extension.api.document("marks.json", { parse: parseMarks, fallback: () => ({ lastUid: 0 }) });
    expect(await marks.update(() => ({ lastUid: 1 }))).toEqual({ lastUid: 1 });
    await writeFile(file, "not json");
    expect(await marks.read()).toEqual({ lastUid: 0 });
    await expect(marks.update(() => ({ lastUid: 2 }))).rejects.toThrow(/cannot read/);
    expect(await readFile(file, "utf8")).toBe("not json");
    expect(() => extension.api.workspace.document("../escape.json", { parse: parseMarks, fallback: () => ({ lastUid: 0 }) })).toThrow(/inside the workspace/);
    expect(() => extension.api.document("../escape.json", { parse: parseMarks, fallback: () => ({ lastUid: 0 }) })).toThrow(/inside the extension's state directory/);
});

test("a server module is activated, served and wound down the way the backend host does it", async () => {
    const extension = await fake({ manifest });
    let deactivated = false;
    await extension.activate({
        activateServer: (api: ExtensionServerApi): ServerActivation => {
            api.routes.mount(async (request) => (new URL(request.url).pathname === "/hello" ? Response.json({ hello: api.stateDir !== "" }) : undefined));
            api.tools.serve(() => [{ name: "echo", description: "echoes", inputSchema: { type: "object" }, effect: "read", call: (args) => args["text"] }]);
            return {
                deactivate: () => {
                    deactivated = true;
                },
                health: () => ({ state: "degraded", detail: "the mailbox is not answering" }),
            };
        },
    });
    expect(await (await extension.route("/hello")).json()).toEqual({ hello: true });
    expect((await extension.route("/missing")).status).toBe(404);
    expect((await extension.tools()).map((tool) => tool.name)).toEqual(["echo"]);
    expect(await extension.callTool("echo", { text: "hi" })).toBe("hi");
    expect(await extension.health()).toEqual({ state: "degraded", detail: "the mailbox is not answering" });
    await extension.deactivate();
    expect(deactivated).toBe(true);
});

test("a process started without the daemon's environment says which variable is missing or unreadable", () => {
    expect(() => connectExtensionProcess({})).toThrow(/missing INTENTIC_EXTENSION_ID/);
    // Never touched: connecting reads the environment alone.
    const env = {
        INTENTIC_EXTENSION_ID: "acme.probe",
        INTENTIC_DAEMON: "http://127.0.0.1:1",
        INTENTIC_EXTENSION_TOKEN: "t",
        INTENTIC_WORKSPACE: "/absent/workspace",
        INTENTIC_EXTENSION_STATE: "/absent/state",
        INTENTIC_EXTENSION_CACHE: "/absent/cache",
    };
    expect(() => connectExtensionProcess({ ...env, INTENTIC_EXTENSION_PERMISSIONS: "{}" })).toThrow(/not a JSON array/);
    expect(() => connectExtensionProcess({ ...env, INTENTIC_EXTENSION_DECLARED: JSON.stringify({ events: ["ci"] }) })).toThrow(
        "INTENTIC_EXTENSION_DECLARED is not the JSON of a declared reach",
    );

    const undeclared = connectExtensionProcess({ ...env, INTENTIC_EXTENSION_PERMISSIONS: JSON.stringify(["GET /ports"]) });
    expect(undeclared.api).toMatchObject({ workspaceRoot: "/absent/workspace", stateDir: "/absent/state", cacheDir: "/absent/cache" });
    expect(() => undeclared.api.work.hold("probes")).toThrow(/permissions\.work/);
    undeclared.close();

    const declared = connectExtensionProcess({ ...env, INTENTIC_EXTENSION_DECLARED: JSON.stringify({ events: [], work: true, exec: [], fires: [] }) });
    declared.api.work.hold("probes").dispose();
    declared.close();
});
