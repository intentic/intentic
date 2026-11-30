// Recorded computer-use calls sent again through today's input handling, without a browser: each call's arguments go
// through the sandbox's real browser router (its target repair, its refusals) to a stand-in backend that only echoes
// what it was handed, and what arrives is checked against today's tool input schemas. A schema or input-repair change
// shows up here as fewer rejected calls, before any agent is paid to find out. The desktop's calls are checked against
// its own tool list; the owner's browser and the connected computers keep their schemas elsewhere and are not replayed.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { RpcMessage } from "../src/agent/tools/turn-mounts.js";
import { createBrowserRouter, type McpToolSchema } from "../src/browser/tools/browser-router.js";
import { browserToolSchemas } from "../src/browser/tools/browser-tools.js";
import { desktopRouter } from "../src/desktop/desktop-tools.js";
import type { RecordedCall, ToolInput } from "./browser-corpus.js";

export type ReplayOutcome = "accepted" | "rejected" | "unknown-tool" | "not-replayed";

export interface ReplayVerdict {
    readonly outcome: ReplayOutcome;
    // Why a call was rejected: the router's refusal, or the schema's first complaint.
    readonly reason?: string;
}

export interface ReplayResult {
    // Checked against the schema as sent, with no repair: what a strict server would have taken.
    readonly raw: ReplayVerdict;
    // Through the router first, the way a call reaches the backend today.
    readonly routed: ReplayVerdict;
}

export interface Replayer {
    readonly replay: (call: RecordedCall) => Promise<ReplayResult>;
    readonly close: () => Promise<void>;
}

// A backend that answers every call with the call itself, so the router's output can be read back.
const ECHO_BACKEND = `
let buffer = "";
process.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    let at;
    while ((at = buffer.indexOf("\\n")) !== -1) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === undefined) continue;
        const result = msg.method === "tools/call"
            ? { content: [{ type: "text", text: "ECHO " + JSON.stringify({ name: msg.params.name, arguments: msg.params.arguments ?? {} }) }] }
            : msg.method === "initialize" ? { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } } : {};
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
    }
});
`;

const ECHO = /^ECHO (.*)$/s;
const EchoSchema = z.object({ name: z.string(), arguments: z.record(z.string(), z.json()) });
const AnswerSchema = z.object({ content: z.array(z.looseObject({ text: z.string().optional() })), isError: z.boolean().optional() });
const ToolListSchema = z.object({
    tools: z.array(
        z.looseObject({
            name: z.string(),
            inputSchema: z
                .looseObject({
                    type: z.string().exactOptional(),
                    properties: z.record(z.string(), z.json()).exactOptional(),
                    required: z.array(z.string()).exactOptional(),
                })
                .exactOptional(),
        }),
    ),
});

type Validators = ReadonlyMap<string, z.ZodType>;

const JsonSchema = z.json();
type Json = z.infer<typeof JsonSchema>;

// Upstream parses with plain zod objects, which drop a key they do not know rather than refuse it; the listed schema
// says `additionalProperties: false` all the same, so it is taken out before the schema judges anything.
const JsonObjectSchema = z.record(z.string(), z.json());
const opened = (value: Json): Json => {
    if (Array.isArray(value)) {
        return value.map(opened);
    }
    const object = JsonObjectSchema.safeParse(value);
    if (!object.success) {
        return value;
    }
    return Object.fromEntries(Object.entries(object.data).flatMap(([key, child]) => (key === "additionalProperties" && child === false ? [] : [[key, opened(child)]])));
};

const validatorsOf = (tools: readonly McpToolSchema[]): Validators =>
    new Map(
        tools.map((tool) => [
            tool.name,
            // SAFETY: a tool's inputSchema is a JSON Schema document (MCP's tools/list contract); opened() only removes keys.
            z.fromJSONSchema(opened(JsonSchema.parse(tool.inputSchema ?? { type: "object" })) as z.core.JSONSchema.JSONSchema),
        ]),
    );

const issueOf = (error: z.ZodError): string => {
    const issue = error.issues[0];
    return issue === undefined ? "invalid" : `${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`;
};

const judged = (validators: Validators, name: string, input: ToolInput): ReplayVerdict => {
    const schema = validators.get(name);
    if (schema === undefined) {
        return { outcome: "unknown-tool", reason: `no tool "${name}" today` };
    }
    const parsed = schema.safeParse(input);
    return parsed.success ? { outcome: "accepted" } : { outcome: "rejected", reason: issueOf(parsed.error) };
};

const withoutAccount = (input: ToolInput): ToolInput => Object.fromEntries(Object.entries(input).filter(([key]) => key !== "account"));

const listed = async (server: { readonly handle: (message: RpcMessage) => Promise<RpcMessage | undefined> }): Promise<McpToolSchema[]> =>
    ToolListSchema.parse((await server.handle({ jsonrpc: "2.0", id: 0, method: "tools/list" }))?.result).tools;

/** A replayer over today's browser router, browser schemas and desktop schemas. Spawns one echo process; close it. */
export const createReplayer = async (): Promise<Replayer> => {
    const dir = await mkdtemp(join(tmpdir(), "browser-replay-"));
    const echo = join(dir, "echo.cjs");
    await writeFile(echo, ECHO_BACKEND);
    const browser = validatorsOf(await browserToolSchemas());
    const desktop = validatorsOf(await listed(desktopRouter()));
    const owner = "replay";
    const router = createBrowserRouter(
        { accounts: {}, owners: { [owner]: { port: 0 } }, soleOwner: owner, backendEnv: {} },
        { toolSchemas: browserToolSchemas, prepare: async () => ({ command: process.execPath, args: [echo], env: { PATH: process.env["PATH"] ?? "" } }) },
    );
    let id = 0;

    const routed = async (call: RecordedCall): Promise<ReplayVerdict> => {
        id += 1;
        const answer = AnswerSchema.safeParse((await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: call.tool, arguments: call.input } }))?.result);
        const text = answer.success ? answer.data.content.map((block) => block.text ?? "").join("\n") : "";
        const echoed = EchoSchema.safeParse(JSON.parse(ECHO.exec(text)?.[1] ?? "null"));
        if (!echoed.success) {
            return { outcome: "rejected", reason: `router: ${text.slice(0, 200)}` };
        }
        // A page's own WebMCP tool: its schema is the page's, not known here.
        return echoed.data.name.startsWith("webmcp_") ? { outcome: "accepted" } : judged(browser, echoed.data.name, echoed.data.arguments);
    };

    return {
        replay: async (call) => {
            if (call.server === "web" || call.server === "browser") {
                return { raw: judged(browser, call.tool, withoutAccount(call.input)), routed: await routed(call) };
            }
            if (call.server === "desktop") {
                const verdict = judged(desktop, call.tool, call.input);
                return { raw: verdict, routed: verdict };
            }
            return { raw: { outcome: "not-replayed" }, routed: { outcome: "not-replayed" } };
        },
        close: async () => {
            router.close();
            await rm(dir, { recursive: true, force: true });
        },
    };
};
