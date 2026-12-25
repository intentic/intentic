import { mkdtempSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionApiVersion } from "@intentic/extension-api/protocol";
import { createApp } from "../app.js";
import { workspaceExtensionsRoot } from "../capabilities/extension-dirs.js";
import { listenerProvidersOf } from "../capabilities/extension-inventory/installed-extensions.js";
import { workspacePaths } from "../workspace/workspace.js";
import { memoryAutomationsStore } from "../automations/automations-slice.testing.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { testConfig } from "../env.config.testing.js";
import { writeExtension } from "./extensions-slice.testing.js";

// Extensions routes, driven over the daemon's HTTP surface exactly as the browser does.
// Fakes and the client are shared (route-services.testing.ts and its siblings).

// A daemon over a workspace and history root of its own, where the owner's approvals of its extensions live, so none
// leaks between tests: `row` is an extension as the list says it now, `author` writes a workspace extension's files.
const daemon = (over: Parameters<typeof services>[0] = {}) => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "ext-routes-")));
    const svc = services({ workspace, config: { ...testConfig, historyRoot: mkdtempSync(join(tmpdir(), "ext-routes-history-")) }, ...over });
    const app = createApp(svc);
    const client = clientFor(app);
    const dirOf = (name: string): string => join(workspaceExtensionsRoot(workspace.root), name);
    return {
        workspace,
        svc,
        app,
        client,
        dirOf,
        row: async (id: string) => (await client.extensions.list()).extensions.find((extension) => extension.id === id),
        author: (name: string, manifest: object, files?: Readonly<Record<string, string>>): void => writeExtension(dirOf(name), { name, ...manifest }, files),
    };
};

test("extensions.setEnabled keeps the extension listed, switches it off, and unwires it daemon-side", async () => {
    const { svc, client, row } = daemon();
    const enabled = async () => (await row("intentic.discord"))?.enabled;

    expect(await enabled()).toBe(true);
    expect((await listenerProvidersOf(svc)).get("discord")).toEqual(new Set(["message", "voice_utterance", "voice_transcript"]));

    await client.extensions.setEnabled({ id: "intentic.discord", enabled: false });

    expect(await enabled()).toBe(false);
    expect((await listenerProvidersOf(svc)).has("discord")).toBe(false);
    expect(await errorCode(client.extensions.processStart({ id: "intentic.discord", name: "gateway" }))).toBe("PRECONDITION_FAILED");

    await client.extensions.setEnabled({ id: "intentic.discord", enabled: true });
    expect(await enabled()).toBe(true);
});

// (2026-11-26) A listener has no check to fail, so the automations it fires are told once, as the switch goes off, why
// nothing reaches them: a Telegram bot's chats, built in and on, which anyone may switch off (the Visitor chat's until it
// left the image, 2026-12-14).
test("switching off the extension whose listener fires an automation says so on that automation", async () => {
    const chat = { id: "chat", trigger: { kind: "listener" as const, provider: "telegram" }, prompt: "Answer.", enabled: true, runs: [] };
    const automations = memoryAutomationsStore([chat, { ...chat, id: "paused", enabled: false }]);
    const { client } = daemon({ automations });

    await client.extensions.setEnabled({ id: "intentic.telegram", enabled: false });

    expect((await automations.get("chat"))?.runs).toMatchObject([{ outcome: "error", detail: expect.stringContaining("intentic.telegram") }]);
    expect((await automations.get("paused"))?.runs).toEqual([]);
    await client.extensions.setEnabled({ id: "intentic.telegram", enabled: true });
    expect((await automations.get("chat"))?.runs).toHaveLength(1);
});

test("an essential extension cannot be switched off, reads enabled over a stale entry, and says so on its row", async () => {
    const { workspace, client } = daemon();
    // Simulates a disabled entry written before essential existed (or by hand); it must not keep the surface shut.
    await mkdir(join(workspace.root, ".intentic/config"), { recursive: true });
    await writeFile(join(workspace.root, ".intentic/config/extension-enablement.json"), JSON.stringify({ "intentic.automations": false }));

    const rows = (await client.extensions.list()).extensions;
    // The only one: maintenance and workflows are listed rather than baked, maintenance's probe sweep follows its own
    // switch, and a workflow run is stopped from the agents board.
    expect(rows.filter((extension) => extension.essential === true)).toMatchObject([{ id: "intentic.automations", enabled: true }]);

    expect(await errorCode(client.extensions.setEnabled({ id: "intentic.automations", enabled: false }))).toBe("BAD_REQUEST");
    await client.extensions.setEnabled({ id: "intentic.automations", enabled: true });
});

test("a workspace extension waits for approval, then lists like any other and serves its bundle by content hash", async () => {
    const { app, client, row, author, dirOf } = daemon();
    author("hello", { entry: "dist/index.js" }, { "dist/index.js": "export const activate = () => {};" });
    await mkdir(dirOf("scratch"), { recursive: true });
    const bundleOf = async (etag = "") => app.request("/extensions/acme.hello/bundle", { headers: { "if-none-match": etag } });

    const waiting = await client.extensions.list();
    expect(waiting.extensions.find((extension) => extension.id === "acme.hello")).toBeUndefined();
    expect(waiting.pending).toEqual([
        {
            id: "acme.hello",
            dir: "hello",
            manifest: expect.objectContaining({ publisher: "acme", name: "hello" }),
            powers: { added: ["runs a UI bundle in your browser"], removed: [], unchanged: [] },
            approvedBefore: false,
            digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
    ]);
    // Nothing of it reaches a browser before the yes.
    expect((await bundleOf()).status).toBe(404);
    await client.extensions.approve({ id: "acme.hello", digest: waiting.pending[0]?.digest ?? "" });

    const list = await client.extensions.list();
    expect(list.pending).toEqual([]);
    const shown = await row("acme.hello");
    expect(shown).toMatchObject({
        source: "workspace",
        commit: "workspace",
        enabled: true,
        // What the editor's extension host tells new code by, since `commit` only names the source.
        revision: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    expect(list.invalid).toEqual([{ dir: "scratch", error: expect.stringContaining("no intentic-extension.json") }]);

    const bundle = await bundleOf();
    expect(await bundle.text()).toBe("export const activate = () => {};");
    const etag = bundle.headers.get("etag") ?? "";
    expect(etag).toMatch(/^[0-9a-f]{64}$/);
    expect((await bundleOf(etag)).status).toBe(304);
    await writeFile(join(dirOf("hello"), "dist", "index.js"), "export const activate = () => { /* v2 */ };");
    expect((await bundleOf(etag)).status).toBe(200);
    // A rebuilt (or landed) bundle reads as new code on the row too, so a page that loaded the old one loads it again.
    const rebuilt = (await row("acme.hello"))?.revision;
    expect(rebuilt).toMatch(/^[0-9a-f]{12}$/);
    expect(rebuilt).not.toBe(shown?.revision);
});

test("the extension list carries every first-party extension, compiled-in UI ones included", async () => {
    const ids = (await daemon().client.extensions.list()).extensions.map((extension) => extension.id).toSorted();
    // Whatever the extensions folder holds, through one enumerator: here all of this repository's, `registry` ones too. An
    // image's folder holds those marked `image` alone (_tools/scripts/image/payload.test.mjs).
    const marked = JSON.parse(readFileSync(join(testConfig.extensionsDir, "delivery.json"), "utf8")) as Record<string, string>;
    expect(ids).toEqual(
        Object.keys(marked)
            .map((name) => `intentic.${name}`)
            .toSorted(),
    );
});

test("extensions.create writes a workspace extension that is listed, enabled and runnable with no build step, and never over one there", async () => {
    const { app, client, row, dirOf } = daemon();
    const named = { publisher: "workspace", name: "release-notes" };
    expect(await client.extensions.create(named)).toEqual({ id: "workspace.release-notes", dir: ".intentic/config/workspace-extensions/release-notes" });

    const listed = await row("workspace.release-notes");
    expect(listed).toMatchObject({ source: "workspace", enabled: true });
    expect(listed?.manifest.permissions).toBeUndefined();
    expect(listed?.manifest.engines.intentic).toBe(`^${extensionApiVersion}`);
    expect(listed?.manifest.contributes?.views).toEqual([{ id: "release-notes", label: "Release Notes", surface: "rail" }]);
    const ready = await client.extensions.readiness({ id: "workspace.release-notes" });
    expect(ready.checks.filter((check) => check.status === "fail")).toEqual([]);
    // Passes because the scaffold declares no daemon reach; `warn` is reserved for a declared-but-unexercised route.
    expect(ready.checks.find((check) => check.id === "permissions")?.status).toBe("pass");

    const bundle = await app.request("/extensions/workspace.release-notes/bundle");
    const source = await bundle.text();
    expect(source).toContain(`export const activate`);
    // Only bare specifiers the import map publishes; a blob URL can't resolve a relative import, so a second file 404s.
    expect([...source.matchAll(/^import .* from "(.*)";$/gmu)].map((match) => match[1])).toEqual(["vue"]);

    const entry = join(dirOf("release-notes"), "extension.js");
    await writeFile(entry, "export const activate = () => { /* edited */ };");
    expect(await errorCode(client.extensions.create(named))).toBe("CONFLICT");
    expect(await readFile(entry, "utf8")).toContain("edited");
});

// (2026-12-23) The form sent every value it held and the daemon dropped what was missing, so a page opened before another
// window's change put the old value back with its next, unrelated save.
test("a save that names what it changes leaves every other setting as another window left it", async () => {
    const { client } = daemon();
    const id = "intentic.network";
    const read = async () => (await client.extensions.settings({ id })).settings;
    await client.extensions.setSettings({ id, settings: { retentionDays: 30, maxItems: 10_000 }, changed: ["retentionDays", "maxItems"] });
    const stale = await read();

    await client.extensions.setSettings({ id, settings: { ...stale, retentionDays: 90 }, changed: ["retentionDays"] });
    await client.extensions.setSettings({ id, settings: { ...stale, maxItems: 500 }, changed: ["maxItems"] });
    expect(await read()).toEqual({ retentionDays: 90, maxItems: 500 });

    // An editor from before `changed` still means the whole answer.
    await client.extensions.setSettings({ id, settings: { maxItems: 700 } });
    expect(await read()).toEqual({ maxItems: 700 });
    expect(await errorCode(client.extensions.setSettings({ id, settings: { nope: 1 }, changed: ["nope"] }))).toBe("BAD_REQUEST");
});

test("usage is counted per declared route, accumulates across reports, and a route no longer declared is dropped", async () => {
    const { client, row } = daemon();
    // First-party extension with a real permissions list, so the filtering manifest is a shipped one.
    const id = "intentic.preview";
    const before = await row(id);
    // `usage` is absent, not empty, until observed; that's how a row tells never-exercised from exercised-but-unused.
    expect(before?.usage).toBeUndefined();
    const [first = "", second = ""] = before?.manifest.permissions?.sandbox ?? [];

    await client.extensions.recordUsage({ reports: { [id]: { [first]: 2 } } });
    // A stale browser reports a route this manifest no longer declares.
    await client.extensions.recordUsage({ reports: { [id]: { [first]: 3, [second]: 1, "DELETE /everything": 9 } } });

    const last = expect.stringMatching(/^\d{4}-\d\d-\d\dT/u);
    expect((await row(id))?.usage).toEqual({ [first]: { calls: 5, last }, [second]: { calls: 1, last } });
});

test("readiness catches what is invisible here and fatal once published, for an extension still waiting for approval too", async () => {
    const { client, author } = daemon();
    author(
        "broken",
        { publisher: "workspace", engines: { intentic: "^1.0.0" }, entry: "extension.js", contributes: { bin: "bin" } },
        { "extension.js": `import { h } from "vue";\nimport { thing } from "./helper.js";\nimport axios from "axios";\nexport const activate = () => {};\n` },
    );
    const { checks } = await client.extensions.readiness({ id: "workspace.broken" });
    const failed = Object.fromEntries(checks.filter((check) => check.status === "fail").map((check) => [check.id, check.detail]));
    expect(failed).toMatchObject({
        // A relative import can't resolve against the blob URL the bundle loads from; reported before axios is considered.
        bundle: expect.stringContaining("./helper.js"),
        engines: expect.stringContaining("^1.0.0"),
        // A CLI directory that was never committed.
        paths: expect.stringContaining("bin directory (bin)"),
    });
});

test("approval is refused for powers that changed since they were shown, and for an extension not waiting", async () => {
    const { client, row, author } = daemon();
    author("grower", {});
    const shown = (await client.extensions.list()).pending[0]?.digest ?? "";

    // Grows a backend while the owner reads the old list.
    author("grower", { server: "server.js" });
    expect(await errorCode(client.extensions.approve({ id: "acme.grower", digest: shown }))).toBe("CONFLICT");
    expect(await errorCode(client.extensions.approve({ id: "intentic.discord", digest: shown }))).toBe("NOT_FOUND");

    const current = (await client.extensions.list()).pending[0];
    expect(current?.powers.added).toEqual(["runs a backend bundle inside the daemon's extension host"]);
    await client.extensions.approve({ id: "acme.grower", digest: current?.digest ?? "" });
    expect(await row("acme.grower")).toMatchObject({ enabled: true });
});
