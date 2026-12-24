import { answeringFetch, streamedResponse } from "../../http/fetch.testing.js";
import { McpClient } from "./mcp-client.js";

const SERVER = { name: "acme", url: "https://mcp.example.com/acme" };
const MIB = 1024 * 1024;

describe("McpClient", () => {
    it("refuses an event-stream answer past its cap that declares no length, without reading it all", async () => {
        // 64 MiB offered in 1 MiB chunks; the cap is 8 MiB.
        const { response, pulled } = streamedResponse(64, MIB, 0x20, { headers: { "content-type": "text/event-stream" } });
        const client = new McpClient(
            SERVER,
            answeringFetch(() => response),
        );

        await expect(client.request("tools/list")).rejects.toThrow("answer to initialize is too large");
        expect(pulled.cancelled).toBe(true);
        expect(pulled.count).toBeLessThanOrEqual(10);
    });

    it("finds the answer in an event stream, past a keep-alive and a notification, its data split over lines", async () => {
        const stream = (text: string): Response => new Response(text, { headers: { "content-type": "text/event-stream" } });
        const answers = [
            stream(`data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n`),
            new Response(null, { status: 202 }),
            stream(
                `: ping\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n` +
                    `event: message\r\ndata: {"jsonrpc":"2.0","id":2,\r\ndata: "result":{"tools":[{"name":"draw"}]}}\r\n\r\n`,
            ),
        ];
        const fetcher = answeringFetch((call) => answers[call - 1] ?? new Response(null, { status: 500 }));

        expect(await new McpClient(SERVER, fetcher).tools()).toEqual([{ name: "draw" }]);
    });
});
