import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, HookInput, McpSdkServerConfigWithInstance, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type HarnessRequest, runAgent } from "../claude-code-runner.js";
import type { QueryFn } from "../claude-code-stream.js";
import { CONTEXT_SERVER } from "./context-prune.js";
import { REACH_SERVER } from "../devices-on-demand.js";
import { PRUNE_TOOL } from "../../../providers/claude/claude-session-prune.js";
import { sumUsage, type UsageFrame } from "../../turn/turn-usage.js";
import { opt } from "../../../../opt.js";
import { SteeringQueue } from "../../../checkpoints/agent-steering.js";
import { parkedCards } from "../../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";

// A turn whose model calls the context prune: its CLI is stopped at the call, the trimmed copy is written beside the
// session, and the same turn goes on in a CLI resuming the copy, or, when the API refuses the copy, the session as it was.
// Integration suite: real session files in a temp store, the runner's own hooks and tool server, a scripted CLI.

const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.doMock("../../../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

const ORIGIN = "6e296ad0-8660-428e-aa79-b014a3c61004";
const NOTE = "pnpm test failed only in auth.spec.ts:42 (token expiry off by one); the rest passed.";
const TEST_OUTPUT = Array.from({ length: 40 }, (_, index) => `test ${index}: a line of output long enough to count`).join("\n");
const FILE_TEXT = Array.from({ length: 30 }, (_, index) => `const line${index} = "source the model may still need";`).join("\n");

/* ---------- the session on disk, as the CLI writes it ---------- */

let uuid = 0;
let parent: string | null = null;
const entry = (sessionFile: string, fields: Record<string, unknown>): void => {
    uuid += 1;
    const line = { uuid: `u${uuid}`, parentUuid: parent, sessionId: ORIGIN, isSidechain: false, ...fields };
    parent = line.uuid;
    appendFileSync(sessionFile, `${JSON.stringify(line)}\n`);
};
const usage = (context: number) => ({ input_tokens: 10, cache_read_input_tokens: context - 10, output_tokens: 50 });
const callLine = (id: string, name: string, input: object, context: number) => ({
    type: "assistant",
    message: { id: `m-${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }], usage: usage(context) },
});
const resultLine = (id: string, content: unknown) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });

// A store holding a session that ran a test suite and read a file.
const storeWithSession = () => {
    const store = mkdtempSync(join(tmpdir(), "context-prune-"));
    const dir = join(store, "projects", "-work");
    mkdirSync(dir, { recursive: true });
    const sessionFile = join(dir, `${ORIGIN}.jsonl`);
    writeFileSync(sessionFile, "");
    parent = null;
    entry(sessionFile, { type: "user", message: { role: "user", content: "fix the failing test" } });
    entry(sessionFile, callLine("b1", "Bash", { command: "pnpm test" }, 30_000));
    entry(sessionFile, resultLine("b1", TEST_OUTPUT));
    entry(sessionFile, callLine("r1", "Read", { file_path: join(WORKSPACE_ROOT, "src/auth.ts") }, 32_000));
    entry(sessionFile, resultLine("r1", FILE_TEXT));
    return { store, sessionFile };
};

/* ---------- the scripted CLI ---------- */

const ASK = { clear: [{ tool: "Bash" }], note: NOTE };

// What each query the turn started was asked: the session it resumed and the message it opened with.
interface Started {
    readonly options: Options;
    readonly opening: SDKUserMessage | undefined;
}

// What the scripted CLI saw of the prune call: the tool's answer and what its PostToolUse hooks returned.
interface Seen {
    answer?: string;
    stopped?: unknown[];
}

// The tools/call answer the test reads.
const ReplySchema = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) });

// The prune tool, called over the server's own MCP connection as the CLI would.
const callPrune = async (server: McpSdkServerConfigWithInstance): Promise<string> => {
    let answered: (reply: unknown) => void = () => undefined;
    const reply = new Promise<unknown>((resolve) => {
        answered = resolve;
    });
    const transport: Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0] = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message) => answered(message),
    };
    await server.instance.connect(transport);
    transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "prune", arguments: ASK } });
    return ReplySchema.parse(await reply).result.content[0]?.text ?? "";
};

// Every hook the turn registered for the prune tool at one event, run as the CLI runs them.
const runHooks = async (options: Options, input: HookInput): Promise<unknown[]> => {
    const matchers: HookCallbackMatcher[] = options.hooks?.[input.hook_event_name] ?? [];
    const hooks = matchers.filter((matcher) => matcher.matcher === PRUNE_TOOL).flatMap((matcher) => matcher.hooks);
    return Promise.all(hooks.map(async (hook) => hook(input, "p1", { signal: new AbortController().signal })));
};

const hookInput = (event: "PreToolUse" | "PostToolUse"): HookInput =>
    // SAFETY: the fields every hook input carries plus the tool call's; the prune hooks read nothing else.
    ({
        hook_event_name: event,
        session_id: ORIGIN,
        transcript_path: "",
        cwd: WORKSPACE_ROOT,
        tool_name: PRUNE_TOOL,
        tool_input: ASK,
        tool_use_id: "p1",
        ...opt("tool_response", event === "PostToolUse" ? [] : undefined),
    }) as HookInput;

const resultFrame = (session: string, fields: Record<string, unknown> = {}) => ({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: session,
    num_turns: 1,
    duration_ms: 5,
    total_cost_usd: 0.01,
    result: "",
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    modelUsage: { "claude-opus-5-5": { contextWindow: 200_000 } },
    ...fields,
});

// The model calls the prune; the CLI writes the call and its result to the session and runs the tool's hooks around it.
async function* prunedLeg(options: Options, sessionFile: string, seen: Seen): AsyncGenerator<unknown> {
    yield { type: "system", subtype: "init", session_id: ORIGIN };
    yield { type: "assistant", session_id: ORIGIN, message: { content: [{ type: "tool_use", id: "p1", name: PRUNE_TOOL, input: ASK }] } };
    entry(sessionFile, callLine("p1", PRUNE_TOOL, ASK, 34_000));
    await runHooks(options, hookInput("PreToolUse"));
    // SAFETY: the runner mounts the prune's server under its name on a turn that has it (claude-code-runner.ts).
    seen.answer = await callPrune(options.mcpServers?.[CONTEXT_SERVER] as McpSdkServerConfigWithInstance);
    entry(sessionFile, resultLine("p1", [{ type: "text", text: seen.answer }]));
    seen.stopped = await runHooks(options, hookInput("PostToolUse"));
    yield { type: "user", session_id: ORIGIN, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "p1", content: seen.answer }] } };
    yield resultFrame(ORIGIN, { terminal_reason: "hook_stopped" });
}

// A leg the API took: a request against its session, words, and a result.
async function* answeredLeg(session: string, words: string): AsyncGenerator<unknown> {
    yield { type: "system", subtype: "init", session_id: session };
    yield {
        type: "stream_event",
        session_id: session,
        parent_tool_use_id: null,
        event: { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 9_000 } } },
    };
    yield { type: "stream_event", session_id: session, parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: words } } };
    yield { type: "assistant", session_id: session, message: { content: [{ type: "text", text: words }] } };
    yield resultFrame(session);
}

// A leg the API refused before taking a request: the CLI's 400, its error result, and the SDK's throw after it.
async function* refusedLeg(session: string): AsyncGenerator<unknown> {
    const said = "API Error: 400 messages.3.content.0: unexpected `tool_use_id` found in `tool_result` blocks";
    yield { type: "system", subtype: "init", session_id: session };
    yield { type: "assistant", session_id: session, error: "invalid_request", message: { content: [{ type: "text", text: said }] } };
    yield resultFrame(session, { is_error: true, terminal_reason: "api_error", result: said });
    throw new Error(`Claude Code returned an error result: ${said}`);
}

// What a turn adds to the scripted one: the tools it is granted, and the servers each leg's CLI was asked to add, by leg.
interface TurnExtras {
    readonly tools?: Partial<HarnessRequest["tools"]>;
    readonly added?: (string[] | undefined)[];
}

const runTurn = async (store: string, legs: ((options: Options, index: number) => AsyncGenerator<unknown>)[], extras: TurnExtras = {}) => {
    const started: Started[] = [];
    const queryFn: QueryFn = ({ prompt, options }) =>
        Object.assign(
            (async function* () {
                const index = started.length;
                // SAFETY: a steerable turn streams its input on every leg (claude-code-stream.ts promptInput, context-prune.ts).
                const input = prompt as AsyncIterable<SDKUserMessage>;
                started.push({ options, opening: (await input[Symbol.asyncIterator]().next()).value });
                // SAFETY: the scripted legs yield SDK wire frames, each with the fields the stream reads.
                yield* legs[index]!(options, index) as AsyncGenerator<SDKMessage>;
            })(),
            {
                // Adds a server to this leg's CLI, as Query.setMcpServers does, saying which it was asked for.
                setMcpServers: async (servers: Record<string, unknown>) => {
                    const leg = started.length - 1;
                    const added = extras.added ?? [];
                    added[leg] = [...(added[leg] ?? []), ...Object.keys(servers).filter((name) => name === "devices")];
                    return { added: ["devices"], removed: [], errors: {} };
                },
            },
        );
    const request: HarnessRequest = {
        execution: unstubbed("execution", {}),
        spec: { prompt: "fix the failing test", cwd: WORKSPACE_ROOT, sessionStore: store, sessionId: ORIGIN, steering: new SteeringQueue() },
        policy: {},
        tools: { contextPrune: true, ...extras.tools },
        credential: { kind: "container" },
        hooks: { cards },
        signal: new AbortController().signal,
    };
    const events: AgentEvent[] = [];
    for await (const event of runAgent(actors, request, queryFn)) {
        events.push(event);
    }
    return { started, events };
};

// A session file's line, as far as these tests read it.
const BlockSchema = z.object({ type: z.string(), content: z.unknown().optional(), input: z.unknown().optional() });
const LineSchema = z.object({
    sessionId: z.string().optional(),
    message: z.object({ content: z.union([z.string(), z.array(BlockSchema)]) }).optional(),
});

const parse = (text: string) =>
    text
        .trim()
        .split("\n")
        .map((raw) => LineSchema.parse(JSON.parse(raw)));

// Every tool block in a session file, by kind, in order.
const blocksIn = (file: string, type: "tool_use" | "tool_result") =>
    parse(readFileSync(file, "utf8")).flatMap((line) => {
        const content = line.message?.content;
        return Array.isArray(content) ? content.filter((block) => block.type === type) : [];
    });

const totals = (events: AgentEvent[]): UsageFrame | undefined =>
    events.filter((event): event is UsageFrame => event.kind === "usage").reduce<UsageFrame | undefined>((sum, frame) => sumUsage(sum, frame), undefined);

test("a prune call ends the CLI there and the same turn goes on resuming a trimmed copy that carries the model's note", async () => {
    const { store, sessionFile } = storeWithSession();
    const seen: Seen = {};
    const { started, events } = await runTurn(store, [
        (options) => prunedLeg(options, sessionFile, seen),
        (options) => answeredLeg(String(options.resume), "The note says auth.spec.ts:42; fixing the expiry check."),
    ]);

    expect(seen.answer).toMatch(/^Clearing 1 tool result, context about 34k → \d+(\.\d)?k tokens\./u);
    expect(seen.stopped).toContainEqual(expect.objectContaining({ continue: false }));
    expect(started).toHaveLength(2);
    const [first, second] = started;
    expect(first?.options.resume).toBe(ORIGIN);
    const copy = String(second?.options.resume);
    expect(copy).not.toBe(ORIGIN);
    expect(second?.options.abortController).not.toBe(first?.options.abortController);

    // The next request reads the copy: the test output stubbed, the file kept, the model's note on its own call.
    const copyFile = join(store, "projects", "-work", `${copy}.jsonl`);
    expect(existsSync(copyFile)).toBe(true);
    expect(blocksIn(copyFile, "tool_result").map((block) => block.content)).toEqual([
        "[Cleared by you with context prune: Bash pnpm test, was 40 lines. Not kept on disk.]",
        FILE_TEXT,
        expect.stringMatching(/^Cleared 1 tool result, context about 34k → .*Your note on this call stands in for what was cleared\.$/u),
    ]);
    expect(blocksIn(copyFile, "tool_use").at(-1)?.input).toEqual(ASK);
    expect(parse(readFileSync(copyFile, "utf8")).every((line) => line.sessionId === copy)).toBe(true);
    // The original stays whole, for the history and for falling back to.
    expect(blocksIn(sessionFile, "tool_result")[0]?.content).toBe(TEST_OUTPUT);

    // Opened by the sandbox's note, not the user's words.
    expect(second?.opening).toMatchObject({ isSynthetic: true, message: { role: "user", content: expect.stringMatching(/^Your context prune took effect: 1 tool result/u) } });

    // The turn went on: the resumed leg's words reached the chat, nothing failed, and the turn's usage says what the prune did.
    expect(events.filter((event) => event.kind === "session").map((event) => event.kind === "session" && event.sessionId)).toEqual([ORIGIN, copy]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "delta", text: expect.stringContaining("auth.spec.ts:42") }));
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(events.at(-1)?.kind).toBe("done");
    const prune = totals(events)?.contextPrune;
    expect(prune).toMatchObject({ calls: 1, cleared: 1, tokensBefore: 34_000 });
    expect(prune?.tokensAfter).toBeLessThan(34_000);
    expect(prune?.fellBack).toBeUndefined();
});

test("a trimmed copy the API refuses falls back to the untrimmed session, and the model is told", async () => {
    const { store, sessionFile } = storeWithSession();
    const seen: Seen = {};
    const { started, events } = await runTurn(store, [
        (options) => prunedLeg(options, sessionFile, seen),
        (options) => refusedLeg(String(options.resume)),
        (options) => answeredLeg(String(options.resume), "Carrying on with the whole context."),
    ]);

    expect(started).toHaveLength(3);
    expect(started[1]?.options.resume).not.toBe(ORIGIN);
    // The untrimmed session, resumed as it stood at the call.
    expect(started[2]?.options.resume).toBe(ORIGIN);
    expect(started[2]?.opening).toMatchObject({
        isSynthetic: true,
        message: { content: expect.stringMatching(/^Your context prune was not applied: the API refused the trimmed copy \(API Error: 400 .*\)\. This session is your whole context again/u) },
    });

    // The refusal is the prune's to answer, not the turn's: no error reaches the chat, and the turn ends in its own words.
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "delta", text: "Carrying on with the whole context." }));
    expect(events.at(-1)?.kind).toBe("done");
    expect(totals(events)?.contextPrune).toEqual({ calls: 1, cleared: 0, fellBack: 1 });
});

// The `devices` loader on the reach server, over one connection for the whole turn: the server instance outlives each
// leg's CLI, as it does in a real turn, and an MCP server takes one transport.
const devicesLoader = () => {
    let call: (() => Promise<string>) | undefined;
    return async (server: McpSdkServerConfigWithInstance): Promise<string> => {
        if (call === undefined) {
            let answered: (reply: unknown) => void = () => undefined;
            let id = 0;
            const transport: Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0] = {
                start: async () => undefined,
                close: async () => undefined,
                send: async (message) => answered(message),
            };
            await server.instance.connect(transport);
            call = async () => {
                const reply = new Promise<unknown>((resolve) => {
                    answered = resolve;
                });
                id += 1;
                transport.onmessage?.({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "devices", arguments: {} } });
                return ReplySchema.parse(await reply).result.content[0]?.text ?? "";
            };
        }
        return call();
    };
};

// A turn that loaded the owner's computers and then pruned: the CLI the prune restarts it in must still list them, or
// Claude Code tells the model the server disconnected, and the loader must not answer "loaded" in a CLI that lacks them.
test("devices its loader added stay mounted in the CLI a prune restarts the turn in, and the loader there adds nothing again", async () => {
    const { store, sessionFile } = storeWithSession();
    const seen: Seen = {};
    const added: (string[] | undefined)[] = [];
    const said: string[] = [];
    const loader = devicesLoader();
    // SAFETY: a turn granted devices mounts the loader as an in-process server under its name (devices-on-demand.ts).
    const reachOf = (options: Options) => options.mcpServers?.[REACH_SERVER] as McpSdkServerConfigWithInstance;
    const { started, events } = await runTurn(
        store,
        [
            async function* (options) {
                said.push(await loader(reachOf(options)));
                yield* prunedLeg(options, sessionFile, seen);
            },
            async function* (options) {
                said.push(await loader(reachOf(options)));
                yield* answeredLeg(String(options.resume), "Still working on rog.");
            },
        ],
        { tools: { remote: [{ name: "devices", url: "http://127.0.0.1:1/mcp/devices", token: "t" }], hostDevices: { ids: ["rog"], self: "rog" } }, added },
    );

    expect(started).toHaveLength(2);
    expect(Object.keys(started[0]?.options.mcpServers ?? {})).not.toContain("devices");
    expect(started[1]?.options.mcpServers?.["devices"]).toEqual({ type: "http", url: "http://127.0.0.1:1/mcp/devices", headers: { Authorization: "Bearer t" } });
    expect(started[1]?.options.mcpServers?.[CONTEXT_SERVER]).toBe(started[0]?.options.mcpServers?.[CONTEXT_SERVER]);
    // Loaded once, by the first leg's CLI; the restarted one started with it and was asked for nothing.
    expect(added).toEqual([["devices"]]);
    expect(said).toEqual([expect.stringContaining("Connected computers:"), expect.stringContaining("Connected computers:")]);
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(events.at(-1)?.kind).toBe("done");
});
