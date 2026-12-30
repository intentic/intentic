import { unambiguousListeners } from "../ports/port-vet.js";
import type { ListeningPort } from "../ports/port-scan.js";
import { createPanelUpstreamResolver, panelDirOf, resolvePanelUpstream } from "./panel-upstream.js";

const ROOT = "/work";
const REPOS = ["app", "intentic", "scratch/notes"];
const DIRS = REPOS.map((repo) => `${ROOT}/${repo}`);

const listener = (port: number, cwd?: string, forwardable = true): ListeningPort => ({
    port,
    host: "127.0.0.1",
    forwardable,
    ...(cwd === undefined ? {} : { cwd }),
});

const panel = (repo: string, listeners: readonly ListeningPort[], assignedPort?: number) => ({
    dir: `${ROOT}/${repo}`,
    siblings: DIRS,
    listeners,
    assignedPort,
});

const serving = (port: number, assigned = false) => ({ state: "serving", port, assigned }) as const;

test.each([
    ["a port with no evidence of ownership", panel("app", [listener(33199)], 33199), { state: "starting" }],
    ["another directory taking the assigned port", panel("app", [listener(33199, "/work/intentic")], 33199), { state: "starting" }],
    ["an IPv6-only server", panel("app", [{ ...listener(3000, "/work/app"), host: "::1" }]), { ...serving(3000), host: "::1" }],
    ["the assigned port", panel("app", [listener(33199, "/work/app"), listener(3000, "/work/app")], 33199), serving(33199, true)],
    // PORT was injected and ignored, or the server was started by hand: the repo answers at one address either way.
    ["the port the repo bound itself", panel("app", [listener(3000, "/work/app")], 33199), serving(3000)],
    ["a server started by hand", panel("app", [listener(3000, "/work/app")]), serving(3000)],
    // A Vite's HMR and optimizer sockets don't read as three apps.
    ["one server per package", panel("app", [listener(3001, "/work/app"), listener(3000, "/work/app")]), serving(3000)],
    [
        "every server when the dev command fans out",
        panel("intentic", [listener(47145, "/work/intentic/_editor/web"), listener(4321, "/work/intentic/_site/site")], 33199),
        {
            state: "several",
            servers: [
                { port: 4321, dir: "_site/site" },
                { port: 47145, dir: "_editor/web" },
            ],
        },
    ],
    ["a nested repo's own server", panel("scratch/notes", [listener(5000, "/work/scratch/notes")]), serving(5000)],
    [
        "nothing for the repo around a nested one",
        { dir: "/work", siblings: DIRS, listeners: [listener(5000, "/work/scratch/notes")], assignedPort: undefined },
        { state: "stopped" },
    ],
    ["nothing for a bind nothing here could dial", panel("app", [listener(3000, "/work/app", false)]), { state: "stopped" }],
    ["starting once a port is assigned", panel("app", [], 33199), { state: "starting" }],
    ["stopped with none", panel("app", []), { state: "stopped" }],
] as const)("a panel hostname resolves to %s", (_name, sockets, expected) => {
    expect(resolvePanelUpstream(sockets)).toEqual(expected);
});

test.each([
    ["app", "/work/app"],
    ["scratch--notes", "/work/scratch/notes"],
    // `<repo>--<app>` is one app instance of a monorepo.
    ["intentic--shop", "/work/intentic/_apps/shop"],
    ["ghost", undefined],
    ["ghost--web", undefined],
])("the panel key %s names %p", (key, dir) => {
    expect(panelDirOf(ROOT, REPOS, key)).toBe(dir);
});

describe("the live resolver", () => {
    it("shares a concurrent scan but checks live listeners again even while the repo list is cached", async () => {
        let scans = 0;
        let clock = 0;
        const resolver = createPanelUpstreamResolver({
            workspaceRoot: ROOT,
            repos: () => Promise.resolve(REPOS),
            listeners: () => {
                scans += 1;
                return Promise.resolve([listener(3000, "/work/app")]);
            },
            portOf: () => undefined,
            ttlMs: 1000,
            now: () => clock,
        });
        const burst = await Promise.all([resolver("app"), resolver("app"), resolver("app")]);
        expect(burst).toEqual([
            { state: "serving", port: 3000, assigned: false },
            { state: "serving", port: 3000, assigned: false },
            { state: "serving", port: 3000, assigned: false },
        ]);
        expect(scans).toBe(1);
        await resolver("app");
        expect(scans).toBe(2);
        clock = 1000;
        await resolver("app");
        expect(scans).toBe(3);
    });

    it("does not assume an assignment is live when the scan fails", async () => {
        const resolver = createPanelUpstreamResolver({
            workspaceRoot: ROOT,
            repos: () => Promise.resolve(REPOS),
            listeners: () => Promise.reject(new Error("procfs is having a day")),
            portOf: (key) => (key === "app" ? 33199 : undefined),
        });
        expect(await resolver("app")).toEqual({ state: "starting", unverified: true });
        expect(await resolver("idle")).toEqual({ state: "stopped", unverified: true });
    });
});

test("a managed pane wins over a cwd-less conflict and no browser debugging socket is a panel", () => {
    const wrong = { ...listener(3200, "/work/app"), session: "agent-other" };
    const exact = { ...listener(3200), session: "panel-app", host: "::1" as const };
    expect(resolvePanelUpstream({ ...panel("app", [wrong, exact], 3200), session: "panel-app" })).toEqual({ ...serving(3200, true), host: "::1" });
    expect(resolvePanelUpstream({ ...panel("app", [wrong], 3200), session: "panel-app" })).toEqual({ state: "starting" });
    expect(
        resolvePanelUpstream(
            panel("app", unambiguousListeners([{ ...listener(3100, "/work/app"), command: "chrome --remote-debugging-port=3100" }]), 3100),
        ),
    ).toEqual({
        state: "starting",
    });
});

// An app that is a container (`docker compose up` with "$PORT:80") is listened for by Docker's proxy, which runs in the
// engine's own terminal and folder.
test("a container publishing the assigned port serves the panel, and one on another port does not", () => {
    const proxy = (port: number) => ({ ...listener(port, "/"), session: "panel-docker", command: `/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port ${port}` });
    expect(resolvePanelUpstream({ ...panel("app", [proxy(3200)], 3200), session: "panel-app" })).toEqual(serving(3200, true));
    expect(resolvePanelUpstream({ ...panel("app", [proxy(3300)], 3200), session: "panel-app" })).toEqual({ state: "starting" });
});

test("an extension preview follows its supervisor's kernel session through a restart", async () => {
    let leader = 91;
    const resolver = createPanelUpstreamResolver({
        workspaceRoot: ROOT,
        repos: async () => REPOS,
        listeners: async () => [{ ...listener(3200), kernelSession: 91, socket: "old" }],
        portOf: () => undefined,
        serviceOf: () => ({ port: 3200, leader }),
    });
    expect(await resolver("ext-gateway")).toEqual({ ...serving(3200, true), socket: "old" });
    leader = 92;
    expect(await resolver("ext-gateway")).toEqual({ state: "starting" });
});
