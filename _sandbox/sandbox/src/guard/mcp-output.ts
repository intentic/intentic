import { z } from "zod";
import type { PostToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { appendFile, mkdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { cleanToolText, parseCleaners, secretValues } from "@intentic/output-cleaners/cleaners";
import { retainIn, retainOffLoop } from "@intentic/output-cleaners/filter";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";

// Applied only to a new result at the hook/door boundary. Never walk or rewrite the session's history.
export interface McpOutputOptions {
    readonly spec?: string | undefined;
    readonly holdout?: number | undefined;
    // Whose result it is: picks the arm, and names the file the whole is kept in, which a role kept to its folders may read
    // back only for its own conversation (roles/workspace-copies.ts).
    readonly conversationId?: string | undefined;
    readonly logsDir: string;
    readonly name?: () => string;
    // The most characters of one result's text the turn hands over (resultCharsFor); absent, MCP_RESULT_CHARS.
    readonly resultChars?: number | undefined;
}

export const mcpHeldOut = (options: McpOutputOptions): boolean => {
    // Stable across runtimes, turns and tools of a conversation; no per-block coin tosses.
    const bucket =
        createHash("sha256")
            .update(options.conversationId ?? "anonymous")
            .digest()
            .readUInt32BE(0) / 0x1_0000_0000;
    return bucket < (options.holdout ?? 0);
};

const retainedAt = (options: McpOutputOptions): readonly [dir: string, name: string] => {
    const owner = options.conversationId !== undefined && isConversationId(options.conversationId) ? `${options.conversationId}-` : "";
    return [join(options.logsDir, "raw-output"), `mcp-${owner}${options.name?.() ?? randomUUID()}.log`];
};

export const retainToolText = (text: string, options: McpOutputOptions): string | undefined => {
    try {
        return retainIn(...retainedAt(options), secretValues(), Number.POSITIVE_INFINITY)(text);
    } catch {
        // if masking inputs cannot be loaded, do not save an unchecked copy or lose the report.
        return undefined;
    }
};

// The same for every tool result over the cap, which comes far too often for the loop to stand still for the disk.
const retainResult = async (text: string, options: McpOutputOptions): Promise<string | undefined> => {
    try {
        return await retainOffLoop(...retainedAt(options), secretValues(), text);
    } catch {
        // as above
        return undefined;
    }
};

/* WHAT THE CLAUDE CLI HANDS OVER WHOLE. Claude Code (2.1.337) sizes an MCP tool's result inside the tool call itself,
   before any PostToolUse hook runs: text it estimates at over half its cap (25,000 tokens, at 4 characters a token) it
   counts, and a result over the cap it saves to a file of its own and replaces with "Error: result (N characters across
   M lines) exceeds maximum allowed tokens. Output has been saved to …", which is all the hook is then handed. So no arm
   and no cleaner set leaves a result above that half: until 2026-12-08 a wait on several children (75,317 characters on
   one line) and a device's run_command (94,032 characters) reached agents only as such a file. */
export const MCP_RESULT_CHARS = 48_000;
// The CLI's own cap on one MCP result, in tokens, which MCP_RESULT_CHARS sits under.
const MCP_OUTPUT_TOKENS = 25_000;

/**
 * The characters of one result's text a turn hands over: MCP_RESULT_CHARS, or for a turn whose profile lowers the CLI's
 * cap (MAX_MCP_OUTPUT_TOKENS, run/decide/profile-loop.ts mcpOutputTokensOf) as much less, at the same 1.92 characters a
 * token of cap. That keeps under half the cap at 4 characters a token, which the CLI hands over without counting, so no
 * text however dense in tokens is saved off.
 */
export const resultCharsFor = (tokens: number | undefined): number =>
    tokens === undefined || tokens >= MCP_OUTPUT_TOKENS ? MCP_RESULT_CHARS : Math.floor((tokens * MCP_RESULT_CHARS) / MCP_OUTPUT_TOKENS);

// Room kept for the footer naming the retained whole, and the line that marks the cut.
const FOOTER_ROOM = 300;
const OMITTED = "\n… output middle omitted …\n";
// The footer this guard writes; text already ending in it was cut at the door (turn-mounts.routes.ts), and cutting the
// cut copy again would retain it and count it twice.
const OUR_FOOTER = /\n--- MCP output: \d+ chars cut · full: retrieve-output \S+ \[pattern\][^\n]*$/u;

// What still exceeds the ceiling after cleaning (the held-out arm, a cleaner set without `cap`, cleaners off): its head
// and its tail, the tail the larger share since it says how a command ended.
const underCeiling = (text: string, ceiling: number): string => {
    const room = ceiling - FOOTER_ROOM;
    if (text.length <= room) {
        return text;
    }
    const head = Math.floor((room - OMITTED.length) * 0.4);
    return `${text.slice(0, head)}${OMITTED}${text.slice(text.length - (room - OMITTED.length - head))}`;
};

const cappedText = async (text: string, tool: string, options: McpOutputOptions): Promise<string> => {
    const snapshot = /browser_(?:snapshot|find)$/.test(tool) || /\[ref=[^\]\n]+\]/.test(text);
    const ceiling = options.resultChars ?? MCP_RESULT_CHARS;
    // A small-window turn's ceiling may sit under the trigger: past it, the text is cut all the same.
    const threshold = Math.min(snapshot ? 49_152 : 16_384, options.resultChars ?? Number.POSITIVE_INFINITY);
    if (text.length <= threshold || OUR_FOOTER.test(text.slice(-1_000))) {
        return text;
    }
    const heldOut = mcpHeldOut(options);
    const off = options.spec === "off";
    const limits = snapshot ? { chars: 32_000, lines: 400, head: 150, tail: 200 } : { chars: 12_000, lines: 100, head: 30, tail: 50 };
    const shown = underCeiling(heldOut || off ? text : cleanToolText(text, { ...limits, enabled: parseCleaners(options.spec) }), ceiling);
    let out = text;
    if (shown.length < text.length) {
        const file = await retainResult(text, options);
        // A failed save must never leave the agent with an irretrievable, shortened result.
        if (file !== undefined) {
            out = `${shown}\n--- MCP output: ${text.length - shown.length} chars cut · full: retrieve-output ${file} [pattern]${snapshot ? " · browser_find can locate omitted elements and refs" : ""}`;
        }
    }
    if (off) {
        // The ledger measures cleaners, and with them off there are none; the ceiling alone is not one.
        return out;
    }
    try {
        await mkdir(options.logsDir, { recursive: true });
        await appendFile(
            join(options.logsDir, "filter-stats.jsonl"),
            `${JSON.stringify({ ts: Date.now(), command: tool, tool, rawBytes: text.length, emittedBytes: out.length, heldOut, cleaners: ["mcp"], matched: ["mcp"], stageBytes: { mcp: text.length - out.length } })}\n`,
        );
    } catch {
        // telemetry cannot cost a tool's result.
    }
    return out;
};

// The SDK and the RPC door deliberately leave tool results opaque; parse only the MCP text envelope we own.
export type ToolOutput = PostToolUseHookInput["tool_response"];
const ResultSchema = z.looseObject({ content: z.array(z.unknown()) });
const TextPartSchema = z.looseObject({ type: z.literal("text"), text: z.string() });

/** Whether a result's text is more than the Claude CLI hands its PostToolUse hook whole (MCP_RESULT_CHARS, or a turn's resultCharsFor). */
export const overHookReach = (result: ToolOutput, ceiling: number = MCP_RESULT_CHARS): boolean => {
    const parsed = ResultSchema.safeParse(result);
    if (!parsed.success) {
        return false;
    }
    const chars = parsed.data.content.reduce<number>((sum, part) => {
        const item = TextPartSchema.safeParse(part);
        return item.success ? sum + item.data.text.length : sum;
    }, 0);
    return chars > ceiling;
};

export const cleanMcpResult = async (tool: string, result: ToolOutput, options?: McpOutputOptions): Promise<ToolOutput> => {
    if (
        options === undefined ||
        !tool.startsWith("mcp__") ||
        /^mcp__(?:ui|watch|code|secrets)__/.test(tool) ||
        tool === "mcp__subagents__wait"
    ) {
        return result;
    }
    try {
        const parsed = ResultSchema.safeParse(result);
        if (!parsed.success) {
            return result;
        }
        const parts = parsed.data.content;
        const textParts = parts.map((part) => TextPartSchema.safeParse(part));
        const totalChars = textParts.reduce((sum, part) => sum + (part.success ? part.data.text.length : 0), 0);
        const multipleTexts = textParts.filter((part) => part.success).length > 1;
        const ceiling = options.resultChars ?? MCP_RESULT_CHARS;
        const cleaned = parts.map(async (part, index) => {
            const item = textParts[index];
            if (item?.success !== true) {
                return part;
            }
            // The CLI sizes the result's text together, so its parts share one ceiling rather than earning one each.
            const scoped =
                multipleTexts && totalChars > ceiling
                    ? { ...options, resultChars: Math.floor((item.data.text.length * ceiling) / totalChars) }
                    : options;
            const text = await cappedText(item.data.text, tool, scoped);
            return text === item.data.text ? part : { ...item.data, text };
        });
        const content = await Promise.all(cleaned);
        return content.some((part, index) => part !== parts[index]) ? { ...parsed.data, content } : result;
    } catch {
        // a cleaner failing must not fail the underlying tool call.
        return result;
    }
};
