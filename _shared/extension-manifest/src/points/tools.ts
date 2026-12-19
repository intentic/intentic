import { z } from "zod";
import type { ContributionPoint } from "../contribution-point.js";

// The one way an extension gives the agent tools: an MCP server the daemon mounts into every turn at its own door
// (`/mcp/<name>`), whichever runtime serves the turn. A plugin's `.mcp.json` reached only Claude Code and spawned a
// process per session; this is served once, for every session.

// A path inside the extension's namespace or on a process's port: segments of [a-z0-9-], each starting alphanumeric,
// joined by single slashes, with none leading or trailing. The regex says all of it, so the authoring schema does too.
export const TOOL_PATH = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

// An MCP tool's name as a server lists it: what `inbox` names its list and brief tools by.
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export const ToolsContributionSchema = z
    .object({
        perCard: z
            .string()
            .regex(/^[a-z0-9][a-z0-9-]*$/)
            .optional()
            .describe(
                "The id of one of this extension's `cli` capability cards. Every turn granted a card of that kind gets one server named by the card's id, handed that card's settings (secrets included) with each call. Absent ⇒ one server for the extension, named by its `name`, in every turn while the extension is enabled.",
            ),
        process: z
            .string()
            .regex(/^[a-z0-9][a-z0-9-]*$/)
            .optional()
            .describe(
                'A process from `contributes.processes`, declared with `port: "auto"`, that answers MCP over Streamable HTTP at `path` on its port. Absent ⇒ your `server` bundle serves the tools.',
            ),
        needs: z
            .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/))
            .min(1)
            .optional()
            .describe(
                "What a turn must hold for the server to mount into it, any one of: `browser`, a sandbox browser account (a browser card or an identity); `owner-browser`, one of the owner's own browsers; or the id of one of this extension's own `cli` cards, a card of that kind. For tools that can do nothing without one: a turn holding none never sees them, so their names cost its requests nothing. Absent ⇒ every turn. Not with `perCard`, whose server already mounts only with its card.",
            ),
        onDemand: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe(
                "For tools most turns never call: one line saying what they are for. A Claude Code turn then starts without their schemas and lists them only when its loader, `mcp__reach__<name>`, is called, described by this line; every other runtime mounts them as usual. Absent ⇒ listed from a turn's first request.",
            ),
        path: z
            .string()
            .regex(TOOL_PATH)
            .optional()
            .describe(
                "Where the MCP endpoint answers, without a leading or trailing slash: on the process's port, or in your backend's own namespace when your `server` bundle speaks MCP itself. Absent with no `process` ⇒ the host serves what `api.tools.serve` returns, which is what you want: the host owns the transport, the deadlines and the card lookup. With `perCard`, a request arrives at `<path>/<card id>`.",
            ),
        inbox: z
            .object({
                list: z.string().regex(TOOL_NAME).describe("The tool that lists this extension's findings as text. Called with `owed` (only what asks the owner for something now) and `where` (a repository, a connection or a site), each optional."),
                brief: z.string().regex(TOOL_NAME).optional().describe("The tool that answers one finding's whole brief, called with `id` as `list` printed it. Absent ⇒ its findings have no brief."),
            })
            .optional()
            .describe(
                "The server's findings join the one `inbox` server every turn gets instead of mounting on their own (2.81.0): its `findings` tool calls `list` on every such extension, and its `brief` tool calls `brief` with the source named. Every tool of this server stays reachable from the turn's shell (`POST /tools/<name>`), never by the model directly. Not with `perCard`.",
            ),
    })
    .meta({
        effect: "mcp",
        mintsServer: true,
        power: { key: "tools${perCard?-${perCard}:}", sentence: 'gives the agent MCP tools${perCard?, one server for each "${perCard}" card:}' },
    });
export type ToolsContribution = z.infer<typeof ToolsContributionSchema>;

export const toolsPoint = {
    name: "tools",
    description:
        "Tools for the agent, as an MCP server the daemon mounts into every turn and every runtime (Claude Code, Codex, Cursor, ACP agents). Serve them from your `server` bundle with `api.tools.serve((card) => [...])`, or from a declared process's port. Replaces an agent plugin's `.mcp.json`, which only Claude Code read.",
    schema: ToolsContributionSchema,
} as const satisfies ContributionPoint;
