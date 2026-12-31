import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { panelsContract } from "@intentic/sandbox-contract/contracts/panels.contract";
import { errorCode, routesClient } from "../harness/route-client.testing.js";
import { tempWorkspace } from "../harness/route-fakes.testing.js";
import { fakeProcesses } from "../processes/processes-slice.testing.js";
import { testConfig } from "../env.config.testing.js";
import type { WorkspacePaths } from "../workspace/workspace.js";
import { createPanelsRoutes } from "./panels.routes.js";

// Operator-panel routes, tested over real repos on disk since these routes report exactly what is in the workspace.
// Panel token auth is the app's middleware, checked there.

type Deps = Parameters<typeof createPanelsRoutes>[0];
type Options = NonNullable<Parameters<typeof createPanelsRoutes>[1]>;

const panelsClient = (workspace: WorkspacePaths, { windows = async () => [], ...overrides }: Partial<Deps> & Options = {}) =>
    routesClient(
        panelsContract,
        createPanelsRoutes(
            {
                workspace,
                config: testConfig,
                panelToken: "panel-secret",
                deviceTunnels: { ports: () => new Set<number>() },
                processes: fakeProcesses(),
                // Nothing listening unless a test overrides it: the scan is a seam, not the real machine's sockets.
                scanPorts: async () => [],
                ...overrides,
            },
            { windows },
        ),
    );

// Zone from the public URL; hostname's sandbox id from the connect token (sha256("token")[0:12]=3c469e9d6c58).
const publicConfig = { ...testConfig, connectToken: "token", sandbox: { ...testConfig.sandbox, publicUrl: "https://sandbox-abc.example.com" } };

// Listens on an OS-assigned port and returns it; the probe behind `servers` dials it for real.
const serve = async (server: http.Server): Promise<number> => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    return typeof address === "object" && address !== null ? address.port : 0;
};

test("panels.list enumerates every repo with its operator panel, runtime status and the content facts extensions detect on", async () => {
    const workspace = tempWorkspace([{ name: "app", panel: true }, { name: "extra" }]);
    const dir = join(workspace.root, "extra");
    writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages: []");
    writeFileSync(join(dir, "turbo.json"), "{}");
    mkdirSync(join(dir, STATE_DIR, "ui"), { recursive: true });
    writeFileSync(join(dir, STATE_DIR, "ui", "index.html"), "<html></html>");
    mkdirSync(join(dir, "docs", "user-stories"), { recursive: true });
    mkdirSync(join(dir, "docs", "architecture"), { recursive: true });
    // "app" is assigned a dead port: running, unhealthy, and nothing to preview.
    const client = panelsClient(workspace, { config: publicConfig, processes: fakeProcesses({ app: 1 }) });
    expect(await client.list()).toEqual({
        panels: [
            {
                repo: "app",
                hasPanel: true,
                start: { from: "operator", command: "pnpm dev" },
                installed: false,
                running: true,
                healthy: false,
                servers: [],
                port: 1,
                directoryUi: false,
                monorepo: false,
                tests: false,
                userStories: false,
                docs: false,
            },
            {
                repo: "extra",
                hasPanel: false,
                installed: true,
                running: false,
                healthy: false,
                servers: [],
                directoryUi: true,
                monorepo: true,
                tests: false,
                userStories: true,
                docs: true,
            },
        ],
    });
});

test("panels.list advertises previewUrl only while the preview hostname really serves the repo", async () => {
    const workspace = tempWorkspace([{ name: "app", panel: true }]);
    const server = http.createServer((_request, response) => response.end("ok"));
    const port = await serve(server);
    const url = "https://preview-app-3c469e9d6c58.example.com";

    // Assigned port answers: the ordinary scaffolded app.
    const scanPorts = async () => [{ port, host: "127.0.0.1" as const, forwardable: true, session: "panel-app" }];
    const running = panelsClient(workspace, { scanPorts, config: publicConfig, processes: fakeProcesses({ app: port }) });
    expect((await running.list()).panels[0]?.previewUrl).toBe(url);

    // Without a connect token nothing would resolve.
    const loopback = panelsClient(workspace, { scanPorts, config: { ...publicConfig, connectToken: "" }, processes: fakeProcesses({ app: port }) });
    expect((await loopback.list()).panels[0]).toMatchObject({ healthy: true, port });
    expect((await loopback.list()).panels[0]?.previewUrl).toBeUndefined();

    // Pinned its own port; assigned port silent: still one address, still previewable.
    const pinned = panelsClient(workspace, {
        config: publicConfig,
        processes: fakeProcesses({ app: 1 }),
        scanPorts: async () => [{ port, host: "127.0.0.1", forwardable: true, cwd: join(workspace.root, "app") }],
    });
    expect((await pinned.list()).panels[0]?.previewUrl).toBe(url);

    // Three servers on their own ports: healthy, but no single hostname can stand for it.
    const fanned = panelsClient(workspace, {
        config: publicConfig,
        processes: fakeProcesses({ app: 1 }),
        scanPorts: async () => [
            { port, host: "127.0.0.1", forwardable: true, cwd: join(workspace.root, "app", "_editor", "web") },
            { port: port + 1, host: "127.0.0.1", forwardable: true, cwd: join(workspace.root, "app", "_site", "site") },
        ],
    });
    const several = (await fanned.list()).panels[0];
    expect(several?.healthy).toBe(true);
    expect(several?.previewUrl).toBeUndefined();
    server.close();
});

// A server outside the sandbox has no session; that absence is itself meaningful, not a gap.
test("panels.list names the terminal each answering dev server is running in", async () => {
    const workspace = tempWorkspace([{ name: "app", panel: true }]);
    const site = http.createServer((_request, response) => response.end("site"));
    const web = http.createServer((_request, response) => response.end("web"));
    const [sitePort, webPort] = await Promise.all([serve(site), serve(web)]);
    const client = panelsClient(workspace, {
        scanPorts: async () => [
            { port: sitePort, host: "127.0.0.1", forwardable: true, cwd: join(workspace.root, "app", "_site", "site"), session: "web-3f2a" },
            { port: webPort, host: "127.0.0.1", forwardable: true, cwd: join(workspace.root, "app", "_editor", "web") },
        ],
    });

    const [panel] = (await client.list()).panels;
    expect(panel?.healthy).toBe(true);
    // Ports are OS-assigned in no fixed order; sorted the same way here instead of assumed.
    expect(panel?.servers).toEqual(
        [
            { port: sitePort, url: `http://localhost:${sitePort}`, dir: join("_site", "site"), session: "web-3f2a" },
            { port: webPort, url: `http://localhost:${webPort}`, dir: join("_editor", "web") },
        ].toSorted((a, b) => a.port - b.port),
    );
    const managedPort = Math.max(sitePort, webPort);
    const managed = panelsClient(workspace, {
        config: publicConfig,
        processes: fakeProcesses({ app: managedPort }),
        scanPorts: async () => [sitePort, webPort].map((port) => ({ port, host: "127.0.0.1" as const, forwardable: true, cwd: join(workspace.root, "app") })),
    });
    const [active] = (await managed.list()).panels;
    expect(active?.servers.map((server) => server.port)).toEqual([managedPort]);
    expect(active?.previewUrl).toBe("https://preview-app-3c469e9d6c58.example.com");
    site.close();
    web.close();
});

test("a listener without a readable cwd needs the panel's own terminal to claim the assignment", async () => {
    const workspace = tempWorkspace([{ name: "app", panel: true }]);
    const server = http.createServer((_request, response) => response.end("ok"));
    const port = await serve(server);
    const managed = { processes: fakeProcesses({ app: port }), config: publicConfig };
    const absent = panelsClient(workspace, managed);
    expect((await absent.list()).panels[0]?.previewUrl).toBeUndefined();
    const listener = { port, host: "127.0.0.1" as const, forwardable: true };
    const unknown = panelsClient(workspace, { ...managed, scanPorts: async () => [listener] });
    expect((await unknown.list()).panels[0]).toMatchObject({ healthy: false, servers: [] });
    const client = panelsClient(workspace, { ...managed, scanPorts: async () => [{ ...listener, session: "panel-app" }] });

    const [panel] = (await client.list()).panels;
    expect(panel?.servers).toEqual([{ port, url: `http://localhost:${port}`, session: "panel-app" }]);
    server.close();
});

test("panels.start runs the repo's operator dir, rejects unknown repos + repos with no panel; stop is idempotent", async () => {
    const workspace = tempWorkspace([{ name: "app", panel: true }, { name: "notes" }]);
    const processes = fakeProcesses();
    const client = panelsClient(workspace, { processes });

    expect(await client.start({ repo: "app" })).toEqual({ ok: true });
    expect(processes.started).toEqual([{ repo: "app", cwd: join(workspace.root, "app", "operator") }]);
    // What it typed is the run plan's, and any window it opens goes to the sandbox desktop.
    expect(processes.specs[0]).toMatchObject({ command: "test -d node_modules || pnpm install && pnpm dev", desktop: true, durable: true });
    // No operator/ means BAD_REQUEST; an unknown repo is NOT_FOUND.
    expect(await errorCode(client.start({ repo: "notes" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.start({ repo: "ghost" }))).toBe("NOT_FOUND");
    expect(await client.stop({ repo: "app" })).toEqual({ ok: true });
    expect(processes.stopped).toEqual(["app"]);
    expect(await errorCode(client.stop({ repo: "ghost" }))).toBe("NOT_FOUND");
});

test("panels.start runs what the repo's own files say: a Cargo binary is `cargo run` at the repo root", async () => {
    const workspace = tempWorkspace([{ name: "game" }]);
    const dir = join(workspace.root, "game");
    writeFileSync(join(dir, "Cargo.toml"), `[package]\nname = "game"\nversion = "0.1.0"\n`);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "main.rs"), "fn main() {}");
    const processes = fakeProcesses();
    const client = panelsClient(workspace, { processes });

    const [listed] = (await client.list()).panels;
    // A Cargo build has no node_modules to wait for; its first compile is what a missing target/ says.
    expect(listed).toMatchObject({ hasPanel: true, start: { from: "cargo", command: "cargo run" }, installed: false });
    expect(await client.start({ repo: "game" })).toEqual({ ok: true });
    expect(processes.specs[0]).toMatchObject({ command: "cargo run", cwd: dir, desktop: true });
});

test("panels.list counts a window a repo's program opened as the repo answering, and stops narrating its start", async () => {
    const workspace = tempWorkspace([{ name: "game" }, { name: "notes" }]);
    const client = panelsClient(workspace, {
        processes: { ...fakeProcesses({ game: 1 }), launchOf: async () => "starting" },
        windows: async () => [
            { id: "0x00400004", title: "Bevy App", cwd: join(workspace.root, "game") },
            { id: "0x00600004", title: "xterm", cwd: "/root" },
        ],
    });
    const panels = new Map((await client.list()).panels.map((panel) => [panel.repo, panel]));
    expect(panels.get("game")).toMatchObject({ running: true, healthy: true, windows: [{ id: "0x00400004", title: "Bevy App" }] });
    expect(panels.get("game")?.launch).toBeUndefined();
    // Nobody's window is listed under a repo that opened none.
    expect(panels.get("notes")?.windows).toBeUndefined();
    expect(panels.get("notes")?.healthy).toBe(false);
});
