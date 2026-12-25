import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import type { ListeningPort } from "../ports/port-scan.js";
import { workspacePaths } from "../workspace/workspace.js";
import { discoverPanels, listenerDir, listenersByRepo, oneServerPerDir, panelKey, windowsByRepo } from "./panels.js";

// A temp workspace of repos (a dir with a .git), each given an operator/ with a `dev` script when asked; what else Start
// can run is run-plan.integration.test.ts's.
const setup = (repos: { name: string; devScript?: boolean }[]) => {
    const root = mkdtempSync(join(tmpdir(), "discover-"));
    for (const { name, devScript } of repos) {
        mkdirSync(join(root, name, ".git"), { recursive: true });
        if (devScript === true) {
            mkdirSync(join(root, name, "operator"));
            writeFileSync(join(root, name, "operator", "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
        }
    }
    return workspacePaths(root);
};

// Each repo with whether Start has anything to run, which is all the discovery tests below ask of the plan.
const runnable = async (workspace: ReturnType<typeof setup>) =>
    (await discoverPanels(workspace)).map(({ repo, plan }) => ({ repo, hasPanel: plan !== undefined }));

test("discovers every repo, sorted, a nested one under its own id, and nothing in an empty workspace", async () => {
    const workspace = setup([{ name: "notes" }, { name: "app", devScript: true }, { name: "scratch/notes" }]);
    expect(await runnable(workspace)).toEqual([
        { repo: "app", hasPanel: true },
        { repo: "notes", hasPanel: false },
        { repo: "scratch/notes", hasPanel: false },
    ]);
    expect(await discoverPanels(setup([]))).toEqual([]);
});

test("the workspace root leads the list only when it has something to run: a Procfile, or a sandbox target in run.json", async () => {
    const workspace = setup([{ name: "app", devScript: true }]);
    expect((await discoverPanels(workspace)).map(({ repo }) => repo)).toEqual(["app"]);

    writeFileSync(join(workspace.root, "Procfile"), "game: cargo run\n");
    const [first] = await discoverPanels(workspace);
    expect(first?.repo).toBe("root");
    expect(first?.plan?.cwd).toBe(workspace.root);

    const declared = setup([]);
    mkdirSync(join(declared.root, STATE_DIR));
    writeFileSync(join(declared.root, RUN_TARGETS_FILE), JSON.stringify({ targets: [{ name: "play", command: "cargo run" }] }));
    expect(await runnable(declared)).toEqual([{ repo: "root", hasPanel: false }]);
});

// A procfs listener as the scan reports it: only the fields the attribution reads.
const listener = (port: number, cwd?: string, forwardable = true): ListeningPort => ({
    port,
    host: "127.0.0.1",
    forwardable,
    ...(cwd === undefined ? {} : { cwd }),
});

test("each repo claims the listeners bound from inside it, the nearest repo first; one nobody can claim is dropped", () => {
    const found = listenersByRepo(
        [
            listener(47145, `${WORKSPACE_ROOT}/intentic/_editor/web`),
            listener(6480, `${WORKSPACE_ROOT}/intentic/_platform/api`),
            listener(3000, `${WORKSPACE_ROOT}/intentic/vendor/widget/src`),
            listener(7878, `${WORKSPACE_ROOT}/integra`),
            listener(8787), // the daemon's own socket, procfs gave up no cwd
            listener(5432, "/var/lib/postgresql"), // outside the workspace entirely
            listener(53, `${WORKSPACE_ROOT}/intentic`, false), // a loopback alias only answering at its own address
        ],
        WORKSPACE_ROOT,
        ["root", "intentic", "intentic/vendor/widget"],
    );
    expect(Object.fromEntries([...found].map(([repo, owned]) => [repo, owned.map(({ port }) => port)]))).toEqual({
        intentic: [47145, 6480],
        "intentic/vendor/widget": [3000],
        root: [7878],
    });
});

test("a repo claims the desktop windows its programs opened, the most specific repo first; a window saying nowhere is nobody's", () => {
    const found = windowsByRepo(
        [
            { id: "0x00400004", title: "Bevy App", cwd: `${WORKSPACE_ROOT}/game` },
            { id: "0x00600004", title: "Settings", cwd: `${WORKSPACE_ROOT}/intentic/vendor/widget/assets` },
            { id: "0x00800004", title: "xterm", cwd: "/root" },
            { id: "0x00a00004", title: "No pid", cwd: undefined },
        ],
        WORKSPACE_ROOT,
        ["game", "intentic", "intentic/vendor/widget"],
    );
    expect(found.get("game")?.map((window) => window.title)).toEqual(["Bevy App"]);
    expect(found.get("intentic/vendor/widget")?.map((window) => window.title)).toEqual(["Settings"]);
    expect(found.get("intentic")).toBeUndefined();
    expect(found.size).toBe(2);
});

test("a listener is named by the package that bound it; one at the repo root has no name to give", () => {
    expect(listenerDir(listener(47145, "/work/intentic/_editor/web"), "/work", "intentic")).toBe("_editor/web");
    expect(listenerDir(listener(7878, "/work/integra"), "/work", "root")).toBe("integra");
    expect(listenerDir(listener(3000, "/work/shop"), "/work", "shop")).toBeUndefined();
    expect(listenerDir(listener(8787), "/work", "shop")).toBeUndefined();
});

// One `pnpm dev` exposes the app and its Vite HMR sidecars on separate ports, at the repo root or in a package.
test("a package's sidecar sockets collapse into the one server the app is on", () => {
    const site = { port: 4321, dir: "_site/site" };
    const demo = { port: 47146, dir: "_site/demo" };
    const root = { port: 47150 };
    expect(oneServerPerDir<{ port: number; dir?: string }>([site, demo, root, { port: 47151 }, { port: 47180, dir: "_site/demo" }])).toEqual([site, demo, root]);
});

test("panelKey maps nested ids to a DNS/tmux-safe label and rejects unsafe names", () => {
    expect(panelKey("app")).toBe("app");
    expect(panelKey("clients/foo")).toBe("clients--foo");
    // Dots and underscores can't ride a one-label subdomain or tmux session name.
    expect(panelKey("my.repo")).toBeUndefined();
    expect(panelKey("my_repo")).toBeUndefined();
});
