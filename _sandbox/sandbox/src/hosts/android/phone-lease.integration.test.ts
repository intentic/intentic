import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { createServices, type Services, servicesTeardown } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { NO_LOG_FILES } from "../../logger.js";
import { hostGuardsOf } from "../../peers/peer-doors.routes.js";
import { type HostClient, hostPeerRoutes } from "../host-peer.js";

// ONE PHONE THROUGH THE REAL DOOR: the daemon's own services and host route, with only the computer behind the socket
// stood in for, so what is tried is that a turn's calls hold the phone and that its end is what lends it on.

const base = mkdtempSync(join(tmpdir(), "phone-lease-"));
const workspaceRoot = join(base, "work");
const historyRoot = join(base, "history");
mkdirSync(workspaceRoot);
mkdirSync(historyRoot);
const services: Services = createServices({ ...testConfig, workspaceRoot, historyRoot }, pino({ level: "silent" }), NO_LOG_FILES);

afterAll(async () => {
    for (const stop of servicesTeardown(services)) {
        await stop();
    }
    rmSync(base, { recursive: true, force: true });
});

const ended = (conversationId: string): void =>
    services.events.publish("run.settled", {
        conversationId,
        run: `run-${conversationId}`,
        actor: undefined,
        speaker: undefined,
        failure: undefined,
        closing: "",
    });

test("a phone in one conversation's hands is the next one's when its turn ends", async () => {
    await services.hosts.enroll(services.hosts.mintPairing("rog").token);
    const reached: string[] = [];
    services.hostHub.attach("rog", {
        // SAFETY: a tool call reads nothing of a computer but its answer to it.
        client: {
            mcp: async (message: { id: number; method: string; params: { name: string } }) => {
                if (message.method === "tools/call") {
                    reached.push(message.params.name);
                }
                return { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "done" }] } };
            },
        } as unknown as HostClient,
        close: () => {},
        announced: { version: "1.0.0" },
    });
    const route = hostPeerRoutes(services, hostGuardsOf(services));
    const call = (conversationId: string, name: string) =>
        route.mcp(
            { id: "rog" },
            { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } },
            { name: "rog", conversationId, signal: new AbortController().signal },
        );

    expect(await call("first", "android_screenshot")).toMatchObject({ result: { content: [{ text: "done" }] } });
    const waiting = call("second", "android_screenshot");
    // What uses no phone goes by meanwhile.
    expect(await call("third", "android_devices")).toMatchObject({ result: { content: [{ text: "done" }] } });
    expect(await call("first", "android_ui_elements")).toMatchObject({ result: { content: [{ text: "done" }] } });
    expect(reached).toEqual(["android_screenshot", "android_devices", "android_ui_elements"]);
    ended("first");
    expect(await waiting).toMatchObject({ result: { content: [{ text: "done" }] } });
    expect(reached.at(-1)).toBe("android_screenshot");
});
