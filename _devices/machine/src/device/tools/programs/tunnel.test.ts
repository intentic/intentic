import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { ScopeError } from "../../policy.js";
import { dialLoopback, tunnelSocketUrl } from "./device-tunnel.js";
import { grantWith } from "../../device-testing.js";

// This machine's end of a `devices reach` tunnel: allowed by either switch that already reaches its loopback, said
// plainly when nothing listens on the port, and aimed at the daemon the link dialled.

const off: DeviceScopes = grantWith();
const ticket = "a".repeat(48);

test("the tunnel route is the link's own daemon, over ws or wss as the link is", () => {
    expect(tunnelSocketUrl("https://sandbox-x.example.dev/")).toBe("wss://sandbox-x.example.dev/system/hosts/tunnel");
    expect(tunnelSocketUrl("http://127.0.0.1:8123")).toBe("ws://127.0.0.1:8123/system/hosts/tunnel");
});

// A port nothing listens on: one the system just handed out and took back.
const deadPort = async (): Promise<number> => {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    // SAFETY: a server listening on a TCP port answers address() with an AddressInfo, never a pipe name or null.
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, "close");
    return port;
};

// (2026-11-10) A host on this machine's network is dialled the way any program here would: behind the same switches, and a
// failure is said before any WebSocket opens.
test("with both switches off nothing is dialled, and past either one a dead port is said to be the port's", async () => {
    const port = await deadPort();
    const base = "http://127.0.0.1:1";
    await expect(dialLoopback({ ticket, port }, off, base)).rejects.toBeInstanceOf(ScopeError);
    await expect(dialLoopback({ ticket, port, host: "127.0.0.1" }, off, base)).rejects.toBeInstanceOf(ScopeError);
    await expect(dialLoopback({ ticket, port }, { ...off, programs: "on" }, base)).rejects.toThrow(`nothing is listening on port ${port}`);
    await expect(dialLoopback({ ticket, port, host: "127.0.0.1" }, { ...off, shell: "on" }, base)).rejects.toThrow(`127.0.0.1 refused port ${port}`);
    await expect(dialLoopback({ ticket, port }, { ...off, programs: "on" }, undefined)).rejects.toThrow("not connected");
});
