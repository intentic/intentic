import { identifyPort } from "./port-identity.js";
import type { ListeningPort } from "./port-scan.js";

// Whose port each row of the Ports view says it is; each case is a listener a stock sandbox actually has.

const identify = (over: Partial<ListeningPort>, serviceSessions: Record<number, string> = {}) => {
    const { title, purpose, origin, kind } = identifyPort(
        { port: 3000, host: "127.0.0.1", forwardable: true, ...over },
        {
            workspaceRoot: "/work",
            extensionProcesses: new Map([["ext-intentic-discord-gateway", { extensionId: "intentic.discord", processName: "gateway" }]]),
            serviceSessions: new Map(Object.entries(serviceSessions).map(([leader, key]) => [Number(leader), key])),
        },
    );
    return { is: [title, origin, kind], purpose };
};

test.each([
    // The daemon's own cwd is the workspace root, which could misfile it as a user's own port.
    [{ command: "node --report-on-fatalerror /opt/sandbox/dist/main.js", cwd: "/work" }, ["Sandbox service", "sandbox", "system"]],
    // Must beat the catch-all above it: also a script under the install dir.
    [{ command: "/usr/local/bin/node /opt/sandbox/dist/extensions/backend/backend-host-main.js", cwd: "/work" }, ["Extension services", "sandbox", "system"]],
    [{ command: "/usr/local/bin/node /opt/sandbox/dist/extensions/backend/threads/backend-threads-main.js", cwd: "/work" }, ["Extension services", "sandbox", "system"]],
    [{ command: "opencode serve --port=4096", cwd: "/work" }, ["Agent engine", "sandbox", "system"]],
    // A user's own checkout outranks the sandbox-binary table.
    [{ command: "opencode serve --port=4096", cwd: "/work/myrepo" }, ["opencode", "unknown", "workspace"]],
    [{ command: "dockerd", session: "panel-docker" }, ["Docker engine", "sandbox", "system"]],
    // The container is the user's to preview; the sandbox only provides the plumbing.
    [{ command: "/usr/bin/docker-proxy -host-port 5440 -container-port 5432", cwd: "/work", session: "panel-docker" }, ["Container port", "container", "workspace"]],
    [
        { command: "node /work/intentic/_editor/web/node_modules/.bin/vite", cwd: "/work/intentic/_editor/web", session: "web-2" },
        ["Vite dev server", "terminal", "workspace"],
    ],
    [{ command: "python -m http.server 8000", cwd: "/work", session: "agent-1a2b3c4d" }, ["Static file server", "agent", "workspace"]],
    [{ command: "node .bin/astro dev", cwd: "/work/site", session: "panel-site" }, ["Astro dev server", "panel", "workspace"]],
    // Nothing explains these: said so rather than guessed, an unknown binary by its own name.
    [{}, ["Unclaimed port", "unknown", "system"]],
    [{ command: "/usr/local/bin/weird-thing --serve", cwd: "/srv" }, ["weird-thing", "unknown", "system"]],
] satisfies [Partial<ListeningPort>, string[]][])("%j is %j", (listener, is) => {
    expect(identify(listener).is).toEqual(is);
});

test("an extension service is recognized by its kernel session even when another process takes its assigned port", () => {
    const services = { 501: "ext-intentic-discord-gateway", 502: "ext-gone-thing" };
    expect(identify({ port: 40085, kernelSession: 503, command: "vite", cwd: "/work/app" }, services).is).toEqual(["Vite dev server", "unknown", "workspace"]);
    expect(identify({ port: 40085, kernelSession: 501, command: "node dist/gateway.js", cwd: "/opt/extensions/discord" }, services).is).toEqual(["Discord gateway", "extension", "system"]);
    // An extension uninstalled mid-scan still reads as what it is.
    expect(identify({ port: 40086, kernelSession: 502, command: "node dist/gateway.js" }, services).is).toEqual(["Extension service", "extension", "system"]);
});

test("a row says where it runs: the folder, the port inside a container, the nested repo a panel serves", () => {
    expect(identify({ command: "vite", cwd: "/work/intentic/_editor/web", session: "web-2" }).purpose).toContain("in intentic/_editor/web");
    expect(identify({ command: "/usr/bin/docker-proxy -container-port 5432" }).purpose).toContain("5432");
    expect(identify({ command: "vite", cwd: "/work/clients/foo", session: "panel-clients--foo" }).purpose).toContain("clients/foo");
});
