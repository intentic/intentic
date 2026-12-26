import { collidesWithReservedServer, CONTROL_MCP_SERVERS } from "../reserved-servers.js";

test("a connection whose id becomes a server name may not take one of the daemon's own", () => {
    for (const kind of ["mcp", "cli", "device", "webext", "phone"]) {
        expect([kind, collidesWithReservedServer(kind, "ui"), collidesWithReservedServer(kind, "komodo")]).toEqual([kind, true, false]);
    }
    // These mint no server: an account called `browser` is ordinary.
    for (const kind of ["browser", "identity", "ssh"]) {
        expect([kind, collidesWithReservedServer(kind, "browser")]).toEqual([kind, false]);
    }
});

test("a server that carries outside content is never control", () => {
    expect(["web", "browser", "desktop", "devices", "diagnostics", "inbox"].filter((name) => CONTROL_MCP_SERVERS.has(name))).toEqual([]);
});
