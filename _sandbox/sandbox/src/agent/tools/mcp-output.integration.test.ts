import { Hono } from "hono";
import { unstubbed } from "@intentic/testing";
import { createTurnMounts, type LeaseOptions } from "./turn-mounts.js";
import { createTurnMountRoute, type MountEndpoints } from "./turn-mounts.routes.js";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { cleanMcpResult, MCP_RESULT_CHARS, mcpHeldOut, type McpOutputOptions } from "../../guard/mcp-output.js";
import { outsideResultHooks, sealedDoor } from "../../guard/outside-results.js";
import { boundChildReport } from "../subagents/waiting/report-bound.js";
import { redactionHooks } from "./agent-redaction.js";
import { turnResultCharsOf } from "../run/decide/profile-loop.js";

const dirs: string[] = [];
const options = (): McpOutputOptions => {
    const logsDir = mkdtempSync(join(tmpdir(), "mcp-output-"));
    dirs.push(logsDir);
    return { logsDir, name: () => "test", conversationId: "conversation" };
};
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});
const result = (text: string) => ({ content: [{ type: "text", text }] });
// SAFETY: callers supply MCP text fixtures or the cleaner, which preserves their content envelope.
const textOf = (value: unknown): string => (value as ReturnType<typeof result>).content[0]!.text;
const long = Array.from({ length: 800 }, (_, i) => `line ${i}: useful text for the model`).join("\n");

// One tool call over HTTP to a turn's mount, answered `text` by a device and cleaned as the door cleans it.
const throughDoor = async (text: string, lease: LeaseOptions, opts: McpOutputOptions): Promise<unknown> => {
    const mounts = createTurnMounts({ baseUrl: () => "http://localhost/mcp" });
    const taken = mounts.lease("conversation", lease);
    const { token = "" } = taken.open({ name: "devices", target: { kind: "device", id: "machine" } });
    const route = createTurnMountRoute(
        mounts,
        unstubbed<MountEndpoints>("endpoints", { device: async () => ({ result: result(text) }) }),
        async (tool, value, _conversation, resultChars) => cleanMcpResult(tool, value, { ...opts, ...(resultChars === undefined ? {} : { resultChars }) }),
    );
    const response = await new Hono().all("/mcp/:mount", route).request("http://localhost/mcp/devices", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ method: "tools/call", params: { name: "run_command" } }),
    });
    taken.release();
    // SAFETY: the endpoint above answers a JSON-RPC result.
    return ((await response.json()) as { result: unknown }).result;
};

// The Claude loop's own hook over one result.
const hooked = async (tool_name: string, tool_response: unknown, opts: McpOutputOptions, secrets?: Parameters<typeof redactionHooks>[0]) => {
    const mask = secrets === undefined ? undefined : redactionHooks(secrets).PostToolUse?.[0]?.hooks[0];
    // SAFETY: the fields this hook reads; SDK-only session metadata is unused.
    const input = { hook_event_name: "PostToolUse", tool_name, tool_input: {}, tool_response, tool_use_id: "t" } as HookInput;
    return outsideResultHooks(() => {}, opts, mask).PostToolUse?.[0]?.hooks[0]?.(input, "t", { signal: new AbortController().signal });
};

test("strict threshold; only text changes, with original retention and accounted footer", () => {
    const opts = options();
    const small = result("x".repeat(16_384));
    expect(cleanMcpResult("mcp__diagnostics__logs", small, opts)).toBe(small);
    const image = { type: "image", data: long, mimeType: "image/png" };
    const resource = { type: "resource", resource: { text: long } };
    const input = { content: [...result(long).content, image, resource], isError: true };
    // SAFETY: the cleaner preserves non-text parts and result metadata.
    const output = cleanMcpResult("mcp__diagnostics__logs", input, opts) as typeof input;
    expect(output.content[1]).toBe(image);
    expect(output.content[2]).toBe(resource);
    expect(output.isError).toBe(true);
    const path = join(opts.logsDir, "raw-output", "mcp-test.log");
    expect(readFileSync(path, "utf8")).toBe(long);
    expect(textOf(output)).toContain(`full: retrieve-output ${path} [pattern]`);
    expect(textOf(output)).toContain("line 0:");
    expect(textOf(output)).toContain("line 799:");
    expect(textOf(output)).not.toContain("line 400:");
    const stat = JSON.parse(readFileSync(join(opts.logsDir, "filter-stats.jsonl"), "utf8"));
    expect(stat.stageBytes).toEqual({ mcp: long.length - textOf(output).length });
    expect(stat.tool).toBe("mcp__diagnostics__logs");
});

test("multi-part text shares the result's ceiling instead of applying it to every part", () => {
    const opts = options();
    const input = { content: Array.from({ length: 5 }, (_, index) => ({ type: "text", text: `${index}:${"x".repeat(9_998)}` })) };
    // SAFETY: the cleaner preserves the text-part envelope; only each part's text changes.
    const output = cleanMcpResult("mcp__device__run_command", input, opts) as typeof input;
    const chars = (value: typeof input) => value.content.reduce((sum, part) => sum + part.text.length, 0);
    expect(chars(input)).toBe(50_000);
    expect(chars(input)).toBeGreaterThan(MCP_RESULT_CHARS);
    expect(chars(output)).toBeLessThanOrEqual(MCP_RESULT_CHARS);
    expect(output).not.toBe(input);
});

test("off, holdout and structural tools return the same reference", () => {
    const opts = options();
    const input = result(long);
    for (const tool of ["Bash", "mcp__ui__show_page", "mcp__watch__start", "mcp__code__run", "mcp__secrets__list", "mcp__subagents__wait"]) {
        expect(cleanMcpResult(tool, input, opts)).toBe(input);
    }
    expect(cleanMcpResult("mcp__diagnostics__logs", input, { ...opts, spec: "off" })).toBe(input);
    expect(cleanMcpResult("mcp__diagnostics__logs", input, { ...opts, holdout: 1 })).toBe(input);
    expect(mcpHeldOut({ ...opts, holdout: 0 })).toBe(false);
    expect(mcpHeldOut({ ...opts, holdout: 1 })).toBe(true);
    expect(readdirSync(opts.logsDir)).toEqual(["filter-stats.jsonl"]);
    expect(JSON.parse(readFileSync(join(opts.logsDir, "filter-stats.jsonl"), "utf8")).heldOut).toBe(true);
});

test("snapshots keep refs at both ends and name browser_find", () => {
    const opts = options();
    const tree = Array.from({ length: 1800 }, (_, i) => `  - button "Open item ${i}" [ref=e${i}]`).join("\n");
    const under = result(tree.slice(0, 49_152));
    expect(cleanMcpResult("mcp__web__browser_snapshot", under, opts)).toBe(under);
    const output = textOf(cleanMcpResult("mcp__browser__browser_click", result(tree), opts));
    expect(output).toContain("[ref=e0]");
    expect(output).toContain("[ref=e1799]");
    expect(output).not.toContain("[ref=e900]");
    expect(output).toContain("browser_find");
    expect(readFileSync(join(opts.logsDir, "raw-output", "mcp-test.log"), "utf8")).toBe(tree);
});

test("omitted errors survive; failed storage leaves the original", () => {
    const opts = options();
    const input = result(long.replace("line 400:", "fatal error at line 400:"));
    expect(textOf(cleanMcpResult("mcp__device__run_command", input, opts))).toContain("fatal error at line 400:");
    expect(cleanMcpResult("mcp__device__run_command", input, { ...opts, logsDir: "/dev/null/cannot-write" })).toBe(input);
});

test("the hook and the daemon's own door apply the same rule, without changing the result they were given", async () => {
    const opts = options();
    const input = result(long);
    const output = await hooked("mcp__diagnostics__logs", input, opts);
    const door = sealedDoor({ handle: async () => ({ result: input }), close: () => {} }, "diagnostics", () => {}, opts);
    const answered = await door.handle({ method: "tools/call", params: { name: "logs" } });
    // Envelope IDs are intentionally fresh on each boundary; all other content must match exactly.
    const normalize = (value: unknown) => JSON.stringify(value).replaceAll(/id=\\"[a-f0-9]+\\"/g, 'id=\\"nonce\\"');
    expect(normalize(output)).toBe(normalize({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: answered?.result } }));
    expect(input).toEqual(result(long));
});

test("a secret is masked before the result is cut and its original kept", async () => {
    const opts = options();
    const output = await hooked("mcp__diagnostics__logs", result(`${long}\nprivate-credential-value`), opts, async () => [{ name: "test", value: "private-credential-value", source: "sandbox" }]);
    expect(JSON.stringify(output)).toContain("retrieve-output");
    expect(JSON.stringify(output)).not.toContain("private-credential-value");
    expect(readFileSync(join(opts.logsDir, "raw-output", "mcp-test.log"), "utf8")).toBe(`${long}\n` + `{{` + `secret:test}}`);
});

test("child reports have a separate generous bound and retrievable file", () => {
    const opts = options();
    expect(boundChildReport(undefined, opts)).toBeUndefined();
    expect(boundChildReport("x".repeat(12_000), opts)).toBe("x".repeat(12_000));
    const output = boundChildReport(long, opts)!;
    expect(output.length).toBeLessThan(12_000);
    expect(output).toStartWith(long.slice(0, 4000));
    expect(output).toContain(long.slice(-7000));
    expect(readFileSync(join(opts.logsDir, "raw-output", "mcp-test.log"), "utf8")).toBe(long);
});

test("the HTTP door cleans a device's result, unless the turn's own hook will", async () => {
    const opts = options();
    expect(textOf(await throughDoor(long, { cleanOutput: true }, opts))).toBe(textOf(cleanMcpResult("mcp__devices__run_command", result(long), opts)));
    expect(textOf(await throughDoor(long, { cleanOutput: false }, opts))).toBe(long);
});

test("MCP retention saves a complete original beyond the shell per-file ceiling", () => {
    const opts = options();
    const original = `start\n${"x".repeat(2_100_000)}\nend`;
    const output = cleanMcpResult("mcp__diagnostics__logs", result(original), opts);
    expect(textOf(output)).toContain("retrieve-output");
    expect(readFileSync(join(opts.logsDir, "raw-output", "mcp-test.log"), "utf8")).toBe(original);
});

/* WHAT THE CLI WOULD NOT HAND ITS HOOK. Claude Code sizes an MCP result inside the call, before PostToolUse: one over its
   cap it saves to a file of its own, so the hook's cleaning never saw a device's 94,032-character run_command output
   (2026-12-08), and the agent was told only "exceeds maximum allowed tokens". */
const deviceOutput = `Exit code 0 (success).\n--- stdout ---\n${Array.from({ length: 668 }, (_, i) => `${String(i).padStart(4, "0")} ${"build step output ".repeat(7)}and its timing`).join("\n")}`;

// Both arms: the cleaned one's cut is under the hook's own threshold, the held-out one's only under the ceiling.
test.each([{ arm: "cleaned", holdout: 0 }, { arm: "held out", holdout: 1 }])(
    "a run_command past what the CLI hands its hook is cut at the door even for Claude ($arm), and its hook cuts nothing again",
    async ({ holdout }) => {
        const opts = { ...options(), holdout };
        const cut = await throughDoor(deviceOutput, { cleanOutput: false }, opts);
        const shown = textOf(cut);
        expect(shown.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
        expect(shown).toContain("Exit code 0 (success).");
        expect(shown).toContain("0667 build step output");
        const path = /retrieve-output (\S+)/u.exec(shown)?.[1] ?? "";
        expect(readFileSync(path, "utf8")).toBe(deviceOutput);
        // It may seal the result as outside content, but cuts nothing again: no second copy kept, no second row counted.
        expect(JSON.stringify(await hooked("mcp__devices__run_command", cut, opts))).toContain(`chars cut · full: retrieve-output ${path} [pattern]`);
        expect(readdirSync(join(opts.logsDir, "raw-output"))).toEqual(["mcp-test.log"]);
        expect(readFileSync(join(opts.logsDir, "filter-stats.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
    },
);

// A lean turn on a 32,768-token window: its CLI caps one MCP result at 4,915 tokens, so 20,000 characters it would hand
// over by default it saves off. The lease names the turn's own ceiling, and the door cuts to it.
test("a small-window turn's door cuts a result under the default ceiling but over its own", async () => {
    const resultChars = turnResultCharsOf({ harnessProfile: "lean", declaredWindow: 32_768 }) ?? 0;
    const output = deviceOutput.slice(0, 20_000);
    expect(output.length).toBeLessThan(MCP_RESULT_CHARS);
    const shown = textOf(await throughDoor(output, { cleanOutput: false, resultChars }, options()));
    expect(shown.length).toBeLessThanOrEqual(resultChars);
    expect(readFileSync(/retrieve-output (\S+)/u.exec(shown)?.[1] ?? "", "utf8")).toBe(output);
});

test("the held-out arm, a cleaner set without the cap and cleaners off still come back under the limit, with the handle", () => {
    for (const arm of [{ holdout: 1 }, { spec: "dedup,wide" }, { spec: "off" }]) {
        const opts = { ...options(), ...arm };
        const shown = textOf(cleanMcpResult("mcp__devices__run_command", result(deviceOutput), opts));
        expect(shown.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
        expect(shown).toContain(`full: retrieve-output ${join(opts.logsDir, "raw-output", "mcp-test.log")} [pattern]`);
        expect(readFileSync(join(opts.logsDir, "raw-output", "mcp-test.log"), "utf8")).toBe(deviceOutput);
    }
});
