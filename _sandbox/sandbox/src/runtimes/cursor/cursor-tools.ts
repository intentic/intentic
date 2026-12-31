import type { McpServerConfig as CursorMcpServer, SDKCustomTool, SDKCustomToolResult, ToolName } from "@cursor/sdk";
import { z } from "zod";
import { DOCUMENT_TOOL_NAME, PAGE_TOOL_NAMES } from "../../agent/pages/page-names.js";
import type { AgentRequest, TurnTools } from "../../agent/providers/agent-request.js";
import { DOOR_CLOSED } from "../../agent/run/held/asked-again.js";
import type { InProcessServer } from "../../agent/tools/turn-mounts.js";
import { opt } from "../../opt.js";
import { JS_TOOL_NAME } from "../../seams/js-tool-names.js";
import { ASK_TOOL_NAMES } from "../../sessions/vocabulary/question-answers.js";
import { CallLeft, type CursorToolContext } from "./cursor-host.js";
import { type CursorOwner, mcpAsk } from "./turn/cursor-approvals.js";
import { secretMaskedCustomTools } from "./turn/cursor-secrets.js";
import { listedCustomTools } from "./turn/cursor-tool-list.js";

// The turn's tools on Cursor's runtime, over its two seams. Every mount is an http server (cursorMcpServers), the list
// every runtime projects, but for the daemon's own servers whose calls outlast Cursor's MCP client: a card waits on a
// person and a wait on a child for longer than that client does. Those are custom tools, whose handlers Cursor calls in
// this process and waits on for as long as they take (cursorCustomTools), generated from the servers themselves: each
// one's own listing says what its tools are, and each call is answered by it.

// How long Cursor's MCP client waits on one call: 60 s, and neither its configuration nor @cursor/sdk has a field for a
// longer one, so cursorMcpServers drops a mount's timeoutMs. The turn's lease carries it instead: the daemon's own servers
// that need longer are handed to this loop (daemon-servers.ts), and a peer that would run past it shortens or refuses the
// call with words for the agent (browser/webext-client-ceiling.ts).
export const CURSOR_MCP_CALL_CEILING_MS = 60_000;

// Cursor's own askQuestion can self-answer in a headless run (a fabricated "skipped by user"), so the daemon's `ask`
// stands in for it. Task stays: a subagent the daemon can't see inside beats one removed.
export const TOOLS_WITHHELD: readonly ToolName[] = ["askQuestion"];

const JsonRecordSchema = z.record(z.string(), z.json());

// A server's listing, as far as Cursor takes one: the schema is handed on as data, exactly as Cursor's own MCP client
// would hand on an http server's.
const hint = z.boolean().exactOptional();
const ListingSchema = z.object({
    tools: z.array(
        z.object({
            name: z.string(),
            description: z.string().optional(),
            inputSchema: JsonRecordSchema,
            annotations: z
                .object({ title: z.string().exactOptional(), readOnlyHint: hint, destructiveHint: hint, idempotentHint: hint, openWorldHint: hint })
                .optional(),
        }),
    ),
});

const ContentSchema = z.union([
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
    // A part Cursor has no shape for (a resource, a link) is handed on as what it says.
    z.json().transform((part) => ({ type: "text" as const, text: JSON.stringify(part) })),
]);
const CalledSchema = z.object({ content: z.array(ContentSchema), isError: z.boolean().optional() });

const RefusalSchema = z.object({ message: z.string() });

// One request to a server in this process; its error is thrown in its own words, which Cursor hands the model.
const requested = async (
    server: InProcessServer,
    method: "tools/list" | "tools/call",
    params: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<unknown> => {
    // The id is this one exchange's: the server renumbers what it is sent (daemon-tools/sdk-door.ts).
    const answer = await server.handle({ jsonrpc: "2.0", id: 1, method, params }, signal);
    if (answer === undefined || answer.error !== undefined) {
        const words = RefusalSchema.safeParse(answer?.error).data?.message ?? `the tool server did not answer ${method}`;
        throw words === DOOR_CLOSED ? new CallLeft(words) : new Error(words);
    }
    return answer.result;
};

// The tools a `default`-mode turn never puts to the person before running: the ones that ask them something, or show
// them something, themselves; a child's report to its parent; and the script runner, which asks once the owner's rules
// have read the script and only where they put up no card of their own (turn-relay.ts `consult`).
const UNASKED: ReadonlySet<string> = new Set([...ASK_TOOL_NAMES, ...PAGE_TOOL_NAMES, DOCUMENT_TOOL_NAME, "mcp__subagents__result", JS_TOOL_NAME]);

/**
 * The daemon's servers this loop serves itself, as Cursor's custom tools, each under the name every other runtime knows it
 * by. `owner` is the person a `default`-mode turn puts each call that changes something to: Cursor runs custom tools past
 * every hook and never asks about one itself (options.d.ts), so its handler is the one place a card can stand.
 */
export const cursorCustomTools = async (
    servers: NonNullable<TurnTools["inProcess"]>,
    owner?: CursorOwner,
): Promise<Record<string, SDKCustomTool>> => {
    const listed = await Promise.all(
        servers.map(async ({ name, server }) =>
            ListingSchema.parse(await requested(server, "tools/list", {})).tools.map(({ name: tool, description, inputSchema, annotations }) => {
                const called = `mcp__${name}__${tool}`;
                const asked = owner !== undefined && annotations?.readOnlyHint !== true && !UNASKED.has(called);
                return [
                    called,
                    {
                        ...opt("description", description),
                        inputSchema,
                        ...opt("annotations", annotations),
                        execute: async (args, context: CursorToolContext): Promise<SDKCustomToolResult> => {
                            const answer = asked && context.begun !== true ? await owner.approve(mcpAsk(name, tool)) : undefined;
                            if (answer?.allow === false) {
                                return answer.reason;
                            }
                            // From here on the call may have done its work, which a daemon after this one has to know.
                            await context.begins?.();
                            const { content, isError } = CalledSchema.parse(
                                await requested(server, "tools/call", { name: tool, arguments: args }, context.signal),
                            );
                            return { content, ...opt("isError", isError) };
                        },
                    } satisfies SDKCustomTool,
                ] as const;
            }),
        ),
    );
    return Object.fromEntries(listed.flat());
};

// Every mount as an http server, the same list every runtime projects. The Claude Code loop's in-process SDK servers and
// plugins have no Cursor projection: the gap behind mcp:"tools", not "full".
export const cursorMcpServers = (request: Pick<AgentRequest, "tools">): Record<string, CursorMcpServer> =>
    Object.fromEntries(
        (request.tools.remote ?? []).map((tool) => [
            tool.name,
            {
                type: "http",
                url: tool.url,
                ...(tool.token !== undefined ? { headers: { Authorization: `Bearer ${tool.token}` } } : {}),
            } satisfies CursorMcpServer,
        ]),
    );

// The daemon's own servers as this turn's custom tools: the ones its tool list names, a stored secret's value masked out of
// what they answer.
export const turnCustomTools = async (
    { inProcess = [], secrets }: Pick<AgentRequest["tools"], "inProcess" | "secrets">,
    owner: CursorOwner | undefined,
    list: readonly string[] | undefined,
): Promise<Record<string, SDKCustomTool>> => {
    const listed = listedCustomTools(await cursorCustomTools(inProcess, owner), list);
    return secrets === undefined ? listed : secretMaskedCustomTools(listed, secrets);
};
