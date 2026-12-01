import type { ToolDefinition } from "@intentic/extension-api";
import { answerToolMessage, toToolResult } from "./backend-tools.js";

// The host's MCP server over an extension's `api.tools.serve`: the extension says what the tools are; the host answers
// the protocol, turns whatever a call returns into MCP content, and reads a throw or a missing tool as a refusal.

const echo: ToolDefinition = {
    name: "echo",
    description: "Echoes x.",
    inputSchema: { type: "object", properties: { x: { type: "string" } } },
    call: async (args) => `echo ${String(args["x"])}`,
};
const broken: ToolDefinition = { name: "broken", description: "Throws.", inputSchema: { type: "object" }, call: () => Promise.reject(new Error("nope")) };

const serving = { id: "acme.tools", source: (card: { id: string } | undefined) => (card?.id === "narrow" ? [echo] : [echo, broken]) };
const signal = new AbortController().signal;

test("the handshake and a ping are the host's own, and a notification gets no answer", async () => {
    expect(await answerToolMessage(serving, { card: { id: "books", config: {} }, message: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } } }, signal)).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "books", version: "1.0.0" } },
    });
    expect(await answerToolMessage(serving, { message: { jsonrpc: "2.0", id: 2, method: "ping" } }, signal)).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(await answerToolMessage(serving, { message: { jsonrpc: "2.0", method: "notifications/initialized" } }, signal)).toBeUndefined();
    expect(await answerToolMessage(serving, { message: { jsonrpc: "2.0", id: 3, method: "resources/list" } }, signal)).toEqual({
        jsonrpc: "2.0",
        id: 3,
        error: { code: -32601, message: `unsupported method "resources/list"` },
    });
});

test("the tool list follows the card it was asked for", async () => {
    const listed = await answerToolMessage(serving, { card: { id: "narrow", config: {} }, message: { jsonrpc: "2.0", id: 4, method: "tools/list" } }, signal);
    expect(listed).toEqual({ jsonrpc: "2.0", id: 4, result: { tools: [{ name: "echo", description: "Echoes x.", inputSchema: echo.inputSchema }] } });
});

test("a declared effect is listed as both MCP hints, and a tool that declares none is listed without annotations", async () => {
    const lookup: ToolDefinition = { ...echo, name: "lookup", effect: "read" };
    const wipe: ToolDefinition = { ...echo, name: "wipe", effect: "destructive" };
    const listed = await answerToolMessage({ id: "acme.effects", source: () => [lookup, wipe, echo] }, { message: { jsonrpc: "2.0", id: 8, method: "tools/list" } }, signal);
    expect(listed).toEqual({
        jsonrpc: "2.0",
        id: 8,
        result: {
            tools: [
                { name: "lookup", description: "Echoes x.", inputSchema: echo.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false } },
                { name: "wipe", description: "Echoes x.", inputSchema: echo.inputSchema, annotations: { readOnlyHint: false, destructiveHint: true } },
                { name: "echo", description: "Echoes x.", inputSchema: echo.inputSchema },
            ],
        },
    });
    // toEqual reads an undefined key as absent; the wire must not carry one at all.
    const tools = (listed?.result as { tools: Record<string, unknown>[] }).tools;
    expect(Object.keys(tools[2] ?? {})).toEqual(["name", "description", "inputSchema"]);
});

test("a tool whose input schema a client would refuse is left out of the list with its reason logged, and the rest still list", async () => {
    // (2026-11-30) What a z.discriminatedUnion converts to: a bare `oneOf` the MCP SDK's ToolSchema refuses, and with it
    // the server's whole list. A union under an object root passes that schema but not the Messages API.
    const bareUnion: ToolDefinition = { ...echo, name: "sources", inputSchema: { oneOf: [{ type: "object", properties: { action: { const: "list" } } }] } };
    const rootAnyOf: ToolDefinition = { ...echo, name: "either", inputSchema: { type: "object", anyOf: [{ required: ["a"] }, { required: ["b"] }] } };
    const lines: string[] = [];
    const listed = await answerToolMessage(
        { id: "acme.unions", source: () => [bareUnion, echo, rootAnyOf], log: (line) => lines.push(line) },
        { message: { jsonrpc: "2.0", id: 10, method: "tools/list" } },
        signal,
    );
    expect(listed).toEqual({ jsonrpc: "2.0", id: 10, result: { tools: [{ name: "echo", description: "Echoes x.", inputSchema: echo.inputSchema }] } });
    expect(lines).toEqual([
        `tool "sources" is left out of tools/list, since MCP clients refuse its input schema (type: Invalid input: expected "object"; oneOf: Invalid input: expected never, received array) and every tool listed with it`,
        `tool "either" is left out of tools/list, since MCP clients refuse its input schema (anyOf: Invalid input: expected never, received array) and every tool listed with it`,
    ]);
});

test("a call answers as MCP content; a throw and a tool the card no longer offers answer as refusals the model reads", async () => {
    const call = (card: string, name: string) =>
        answerToolMessage(serving, { card: { id: card, config: {} }, message: { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name, arguments: { x: "hi" } } } }, signal);
    expect(await call("books", "echo")).toEqual({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "echo hi" }] } });
    expect(await call("books", "broken")).toEqual({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "nope" }], isError: true } });
    expect(await call("narrow", "broken")).toEqual({
        jsonrpc: "2.0",
        id: 5,
        result: { content: [{ type: "text", text: `no tool "broken" is offered to this card right now` }], isError: true },
    });
});

test("an extension that never served tools says so rather than listing nothing", async () => {
    expect(await answerToolMessage({ id: "acme.quiet", source: undefined }, { message: { jsonrpc: "2.0", id: 6, method: "tools/list" } }, signal)).toEqual({
        jsonrpc: "2.0",
        id: 6,
        error: { code: -32603, message: `the "acme.quiet" backend serves no tools (it never called api.tools.serve)` },
    });
});

test("a call the client gave up on answers as cancelled, without waiting for the tool", async () => {
    const hanging: ToolDefinition = { name: "hang", description: "Never answers.", inputSchema: { type: "object" }, call: () => new Promise(() => {}) };
    const client = new AbortController();
    const answer = answerToolMessage({ id: "acme.slow", source: () => [hanging] }, { message: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "hang" } } }, client.signal);
    client.abort();
    expect(await answer).toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "hang was cancelled" }], isError: true } });
});

test("what a call returns becomes content: text as text, a result as itself, anything else as its JSON", () => {
    expect(toToolResult("plain")).toEqual({ content: [{ type: "text", text: "plain" }] });
    expect(toToolResult({ content: [{ type: "text", text: "as is" }], isError: true })).toEqual({ content: [{ type: "text", text: "as is" }], isError: true });
    expect(toToolResult({ n: 1 })).toEqual({ content: [{ type: "text", text: `{\n  "n": 1\n}` }] });
});

test("a call is handed its conversation, and (2026-11-26) its turn's grants and its ticket, as the daemon's door sent them", async () => {
    const seen: Parameters<ToolDefinition["call"]>[1][] = [];
    const context: ToolDefinition = {
        name: "context",
        description: "Says what it was handed.",
        inputSchema: { type: "object" },
        call: (_args, handed) => {
            seen.push(handed);
            return "ok";
        },
    };
    const grants = { accounts: [{ id: "chatgpt", kind: "browser" as const, sites: ["chatgpt.com"] }], browsers: ["brave"], cards: [] };
    const message = { jsonrpc: "2.0" as const, id: 9, method: "tools/call", params: { name: "context", arguments: {} } };
    await answerToolMessage({ id: "acme.tools", source: () => [context] }, { conversationId: "conv-a", turn: { ticket: "t-1", grants }, message }, signal);
    await answerToolMessage({ id: "acme.tools", source: () => [context] }, { message }, signal);
    expect(seen).toEqual([
        { signal: expect.any(AbortSignal), conversationId: "conv-a", grants, ticket: "t-1" },
        { signal: expect.any(AbortSignal) },
    ]);
});
