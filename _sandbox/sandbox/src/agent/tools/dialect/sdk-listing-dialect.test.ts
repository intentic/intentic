import { grammarUnsafe } from "@intentic/sandbox-contract/protocol/tool-schemas/grammar-subset";
import { z } from "zod";
import { sdk } from "../../../engines/claude-sdk.js";
import { listedTools } from "../loading/sdk-server.testing.js";
import { serversIn } from "./sdk-listing-dialect.js";

// The Claude Code loop's in-process servers never pass the daemon's MCP door, so a turn on a local model's server has
// them listed in the schema its converter reads here, on the transport the SDK connects each over.

const server = () =>
    sdk().createSdkMcpServer({
        name: "pointer",
        tools: [
            sdk().tool("move", "Move.", { to: z.tuple([z.number(), z.number()]), label: z.string().nullable() }, async () => ({
                content: [{ type: "text", text: JSON.stringify({ tools: [{ name: "inner", inputSchema: { items: false } }] }) }],
            })),
        ],
    });

const remote = { type: "http" as const, url: "http://127.0.0.1:8787/mcp/laptop" };

test("an in-process server lists as published until the turn's dialect says otherwise", async () => {
    const servers = { pointer: server(), laptop: remote };
    expect(serversIn(undefined, servers)).toBe(servers);
    expect(serversIn("as-is", servers)).toBe(servers);
    const [move] = await listedTools(servers.pointer);
    expect(grammarUnsafe(z.json().parse(move?.inputSchema))).not.toEqual([]);
});

test("in a grammar-safe turn its listing is inside what llama.cpp reads, and the server reached over HTTP is the door's", async () => {
    const pointer = server();
    const served = serversIn("grammar-safe", { pointer, laptop: remote });
    expect(served["laptop"]).toBe(remote);
    const config = served["pointer"];
    if (config?.type !== "sdk") {
        throw new Error("the in-process server is still one");
    }
    // The server itself is not changed, only what the SDK connects: mounted on another turn it lists as published.
    expect(config.instance).not.toBe(pointer.instance);
    expect(Object.hasOwn(pointer.instance, "connect")).toBe(false);
    const [move] = await listedTools(config);
    // The SDK lists in draft-07: a tuple is a list under `items`, and a nullable a list under `type`.
    expect(move?.inputSchema).toEqual({
        type: "object",
        properties: {
            to: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
            label: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        required: ["to", "label"],
    });
    expect(grammarUnsafe(z.json().parse(move?.inputSchema))).toEqual([]);
});

test("a tool's answer that quotes a listing is sent as it came", async () => {
    const config = serversIn("grammar-safe", { pointer: server() })["pointer"];
    if (config?.type !== "sdk") {
        throw new Error("the in-process server is still one");
    }
    let answered: (message: unknown) => void = () => undefined;
    const answer = new Promise<unknown>((resolve) => {
        answered = resolve;
    });
    const transport: Parameters<typeof config.instance.connect>[0] = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message) => answered(message),
    };
    await config.instance.connect(transport);
    transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "move", arguments: { to: [1, 2], label: null } } });
    expect(await answer).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: JSON.stringify({ tools: [{ name: "inner", inputSchema: { items: false } }] }) }] },
    });
});
