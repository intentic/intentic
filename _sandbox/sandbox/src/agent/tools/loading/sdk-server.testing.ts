import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

// An in-process SDK server's tools as the CLI's `tools/list` receives them: driven over the server's public connect(),
// so every schema is converted by the SDK and every tool's `_meta` is what the CLI reads its loading off.

type DoorTransport = Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0];
type JsonRpc = Parameters<DoorTransport["send"]>[0];

const ListedToolSchema = z.object({
    name: z.string(),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
    annotations: z.record(z.string(), z.unknown()).optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
});
export type ListedTool = z.infer<typeof ListedToolSchema>;

const ListReplySchema = z.object({ id: z.number(), result: z.object({ tools: z.array(ListedToolSchema) }) });

export const listedTools = async (server: McpSdkServerConfigWithInstance): Promise<readonly ListedTool[]> => {
    let resolve: (tools: readonly ListedTool[]) => void = () => undefined;
    const listed = new Promise<readonly ListedTool[]>((done) => {
        resolve = done;
    });
    const transport: DoorTransport = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message: JsonRpc) => {
            const reply = ListReplySchema.safeParse(message);
            if (reply.success) {
                resolve(reply.data.result.tools);
            }
        },
    };
    await server.instance.connect(transport);
    transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    return listed;
};

// The names of the tools the CLI keeps in every request: a tool is, when its own `_meta` says so (the SDK stamps every
// tool of a server mounted with `alwaysLoad`).
export const alwaysLoadedOf = (tools: readonly ListedTool[]): readonly string[] =>
    tools.filter((tool) => tool["_meta"]?.["anthropic/alwaysLoad"] === true).map((tool) => tool.name);

// One tool as the Messages API is sent it, in characters of JSON: what a loaded tool costs every request.
export const definitionChars = (server: string, tool: ListedTool): number =>
    JSON.stringify({ name: `mcp__${server}__${tool.name}`, description: tool.description ?? "", input_schema: tool.inputSchema }).length;
