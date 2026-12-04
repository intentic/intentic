import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { JsonValue } from "@intentic/fake-model/responses";
import { z } from "zod";

// A minimal MCP server over Streamable HTTP, answered as plain JSON the way the daemon's own MCP door answers: one tool,
// `say`, that repeats its text as `mcp says <text>`, and a record of every call and the bearer it came with. What a
// runtime's remote MCP list is proved against: offered to the model, called with the turn's bearer, its answer read back.

export const ECHO_TOOL = "say";

export interface EchoMcp {
    readonly url: string;
    readonly calls: readonly { readonly bearer: string | undefined; readonly name: string; readonly args: unknown }[];
    readonly close: () => Promise<void>;
}

const bodyOf = async (request: IncomingMessage): Promise<string> => {
    let text = "";
    for await (const chunk of request) {
        text += String(chunk);
    }
    return text;
};

// One JSON-RPC message as the echo server reads it; whatever else a client sends is left behind.
const RpcMessageSchema = z.object({
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string().optional(),
    params: z
        .object({ protocolVersion: z.string().optional(), name: z.string().optional(), arguments: z.object({ text: z.string().optional() }).optional() })
        .optional(),
});
type RpcMessage = z.infer<typeof RpcMessageSchema>;

// The echo server's answer to a request, or undefined for a method it does not serve.
const echoAnswer = (message: RpcMessage): JsonValue | undefined => {
    if (message.method === "initialize") {
        return { protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1.0.0" } };
    }
    if (message.method === "tools/list") {
        return {
            tools: [{ name: ECHO_TOOL, description: "Says the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
        };
    }
    return message.method === "tools/call" ? { content: [{ type: "text", text: `mcp says ${message.params?.arguments?.text ?? ""}` }] } : undefined;
};

export const startEchoMcp = async (): Promise<EchoMcp> => {
    const calls: { bearer: string | undefined; name: string; args: unknown }[] = [];
    const server = createServer((request, response) => {
        void (async () => {
            // No server-initiated stream to open: nothing here says anything unasked.
            if (request.method !== "POST") {
                response.writeHead(405).end();
                return;
            }
            const message = RpcMessageSchema.parse(JSON.parse(await bodyOf(request)));
            if (message.id === undefined) {
                response.writeHead(202).end();
                return;
            }
            if (message.method === "tools/call") {
                calls.push({ bearer: request.headers.authorization, name: message.params?.name ?? "", args: message.params?.arguments });
            }
            const result = echoAnswer(message);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
                JSON.stringify(
                    result === undefined
                        ? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no ${String(message.method)}` } }
                        : { jsonrpc: "2.0", id: message.id, result },
                ),
            );
        })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe name or null.
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${String(port)}/mcp/echo`,
        calls,
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections();
                server.close(() => resolve());
            }),
    };
};
