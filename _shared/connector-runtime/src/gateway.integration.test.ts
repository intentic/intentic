import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { deliveryReceipts } from "./durable/delivery-receipts.js";
import { unsentReplies } from "./durable/unsent-replies.js";
import { EXTENSION_PROCESS_ENV } from "@intentic/sandbox-contract/extension-protocol";
import { listenerRouteUrl } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { connectorGateway, deliverAnswer } from "./gateway.js";
import type { Logger } from "./log.js";
import { GatewayRefusal } from "./post-failure.js";
import { deliverChunked } from "./reply.js";

// The status a delivery answers is what the daemon's outbox decides by: 503 was not posted and is tried for a day, 504
// may have been and is not tried again, 502 as every failure read before.
describe("the deliver door", () => {
    const silent: Logger = { info: () => {}, warn: () => {}, error: () => {} };
    const door = () => {
        const receipts = deliveryReceipts(join(mkdtempSync(join(tmpdir(), "deliver-")), "receipts.json"), silent);
        const owed: string[] = [];
        const unsent = unsentReplies({ owe: async ({ replies }) => void owed.push(...replies.map(({ id }) => id)) });
        const ask = async (deliver: () => Promise<void>, id = "r1") =>
            (await deliverAnswer("test", deliver, { receipts, unsent, log: silent }, JSON.stringify({ channelId: "c", text: "hi", id }))).status;
        return { ask, unsent, owed };
    };
    const failing = (error: Error) => async (): Promise<void> => {
        throw error;
    };

    test("says whether a failed post may be tried again", async () => {
        const { ask } = door();
        expect(await ask(failing(new GatewayRefusal("not connected", "unsent")))).toBe(503);
        expect(await ask(failing(new Error("anything")))).toBe(502);
        expect(await ask(async () => {})).toBe(200);
    });

    test("a post that may have arrived is not posted again by a repeat of its id", async () => {
        const { ask } = door();
        expect(await ask(failing(new GatewayRefusal("no confirmation", "unconfirmed")))).toBe(504);
        let posted = 0;
        expect(await ask(async () => void (posted += 1))).toBe(504);
        expect(posted).toBe(0);
    });

    test("a long text that failed halfway keeps its bounded tries, since each posts its start again", async () => {
        const { ask } = door();
        let sent = 0;
        const halfway = async (): Promise<void> => {
            const post = async (): Promise<void> => {
                sent += 1;
                if (sent > 1) {
                    throw new GatewayRefusal("not connected", "unsent");
                }
            };
            await deliverChunked(["bot"], post, "aabb", 2, () => new Error("none"));
        };
        expect(await ask(halfway)).toBe(502);
    });

    test("a kept text's arrival lets the chat be answered live again", async () => {
        const { ask, unsent, owed } = door();
        const place = { channelId: "c" };
        await unsent.keep(place, ["hi"]);
        expect(await ask(failing(new GatewayRefusal("not connected", "unsent")), owed[0])).toBe(503);
        expect(unsent.waiting(place)).toBe(true);
        expect(await ask(async () => {}, owed[0])).toBe(200);
        expect(unsent.waiting(place)).toBe(false);
    });
});

// A gateway beside others on a thread of the extension host: it has only what it is handed, and is ended by a call.
describe("a gateway started by a call", () => {
    const PROVIDER = "test";
    const daemonOf = () => {
        const asked: string[] = [];
        const server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (request) => {
                const { pathname } = new URL(request.url);
                asked.push(pathname);
                return Response.json(
                    pathname === listenerRouteUrl("state", PROVIDER)
                        ? { automations: [{ id: "a", enabled: true }], connectors: [{ id: "card", config: { provider: PROVIDER, token: "t" } }] }
                        : {},
                );
            },
        });
        return { server, asked };
    };
    const freePort = async (): Promise<number> => {
        const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
        const port = spare.port ?? 0;
        await spare.stop(true);
        return port;
    };
    const events: string[] = [];
    const startProcess = connectorGateway<{ provider: string; token: string }, string>(
        { main: false },
        {
            provider: PROVIDER,
            statusMs: 20,
            create: () => ({
                desired: (connectors) => connectors.map(({ id, config }) => [id, config] as const),
                keyOf: ({ token }) => token,
                open: async (slotId, { token }) => {
                    events.push(`open ${slotId}`);
                    return token;
                },
                close: async (slotId, _handle, reason) => void events.push(`close ${slotId}: ${reason}`),
            }),
        },
    );

    test("it serves on its port, holds its connections, and on a stop lets go of both and says nothing more", async () => {
        const { server, asked } = daemonOf();
        const dir = mkdtempSync(join(tmpdir(), "called-gateway-"));
        const port = await freePort();
        const env = {
            PORT: String(port),
            [EXTENSION_PROCESS_ENV.daemon]: `http://127.0.0.1:${String(server.port)}`,
            [EXTENSION_PROCESS_ENV.token]: "extension-token",
            [EXTENSION_PROCESS_ENV.id]: `intentic.${PROVIDER}`,
            [EXTENSION_PROCESS_ENV.workspace]: dir,
            [EXTENSION_PROCESS_ENV.state]: dir,
            [EXTENSION_PROCESS_ENV.cache]: dir,
        };
        const heard = process.listenerCount("SIGTERM");
        const health = (): Promise<string> => fetch(`http://127.0.0.1:${String(port)}/health`).then((answer) => answer.text(), () => "gone");
        try {
            // Twice on one port: what a start holds, its stop gave back.
            for (let time = 0; time < 2; time += 1) {
                events.length = 0;
                const running = await startProcess({ env });
                expect(await health()).toBe("ok");
                await waitFor(() => expect(events).toEqual(["open card"]));
                await waitFor(() => expect(asked).toContain(listenerRouteUrl("status", PROVIDER)));
                await running?.stop?.();
                expect(events).toEqual(["open card", "close card: shutdown"]);
                expect(await health()).toBe("gone");
            }
            asked.length = 0;
            await Bun.sleep(60);
            expect(asked).toEqual([]);
            expect(process.listenerCount("SIGTERM")).toBe(heard);
        } finally {
            await server.stop(true);
        }
    });

    test("one that cannot start says so to its caller and ends nothing", async () => {
        await expect(startProcess({ env: {} })).rejects.toThrow();
    });
});
