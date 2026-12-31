import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { readBody, sendJson } from "@intentic/testing/http-fake";
import { anthropicFrames, type AnthropicReply, anthropicRequest } from "./anthropic.js";
import {
    assistantMessage,
    customToolCall,
    execScriptCall,
    functionCall,
    hasTool,
    type FakeUsage,
    type JsonValue,
    responseFrames,
    type ResponsesRequest,
    type SseFrame,
} from "./responses.js";

// Fakes the model, one layer past the CLI: the real `codex` binary reads its real config, assembles its real prompt,
// and posts here, so the test exercises the real CLI/config/prompt path instead of a scripted event list standing in
// for it. `requests` records what actually reached the wire, turning capability claims into assertions.

// One step of a scripted conversation, consumed in order; the last one repeats so an extra request (a retry, a
// follow-up) gets it again instead of a 500.
export interface ScriptedStep {
    /** Answer with prose and end the turn; on the chat-completions surface, a step with a call as well says it first. */
    readonly text?: string;
    /** Run a shell command, through whichever shell tool the request offered. */
    readonly shell?: string;
    /** Call a named function tool with these arguments, then continue to the next step. */
    // `namespace` names the group a Responses request offered the tool in (Codex's `mcp__server`); other surfaces ignore it.
    readonly call?: { readonly name: string; readonly args: JsonValue; readonly namespace?: string };
    // Call a freeform tool with raw text (Codex's `apply_patch`); the Responses surface's own, prose on the others.
    readonly custom?: { readonly name: string; readonly input: string };
    /** Fail this request at the HTTP layer: how a rate limit, an auth refusal or an outage is scripted. */
    // `headers` ride the refusal as a provider sends them (a 429's rate-limit headers are what a CLI decides its wait by).
    readonly failWith?: { readonly status: number; readonly body: JsonValue; readonly headers?: Readonly<Record<string, string>> };
    // Take the request and never answer it, the connection held open until the model closes: how a provider that went
    // silent mid-request is scripted (a stall watchdog's case, or a turn stopped while it waits).
    readonly hang?: true;
    // Say it over this long, prose a word at a time: how a turn is caught while the model is talking.
    readonly overMs?: number;
    // With `overMs`: half of it said, the rest waits for this, with the pings a provider sends meanwhile. For a model that has
    // to be talking still, however long the machine takes over what happens in between.
    readonly until?: () => Promise<unknown>;
    /** Token counts for this step's `response.completed`. */
    readonly usage?: FakeUsage;
}

interface FakeModelOptions {
    readonly script?: readonly ScriptedStep[];
    // Answers by request content, not position: immune to retries and cross-test ordering.
    readonly respond?: (request: ResponsesRequest) => ScriptedStep | undefined;
    /** Bearer the OpenAI surface requires. Unset accepts any, which is what most scenarios want. */
    readonly requireKey?: string;
    /** The port to listen on, for a model that is configured before it starts. Unset takes any. */
    readonly port?: number;
}

export interface FakeModel {
    /** What to configure as the provider's base URL. The CLI appends `/v1` itself, so this carries no path. */
    readonly baseUrl: string;
    /** Every Responses body this model was sent, in order: what a test asserts actually reached the wire. */
    readonly requests: readonly ResponsesRequest[];
    /** Bearer tokens seen, in order, so a test can prove which credential the CLI used. */
    readonly bearers: readonly (string | undefined)[];
    /** Each recorded request's `anthropic-beta` header, in order: a switch a CLI throws outside the body. */
    readonly betas: readonly (string | undefined)[];
    close(): Promise<void>;
}

const EVENT_STREAM = { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" };

const WORDS = /\S+\s*/gu;
const wordsOf = (text: string): readonly string[] => text.match(WORDS) ?? [text];

type Pace = Pick<ScriptedStep, "overMs" | "until">;

const PING_MS = 1_000;
// Anthropic's is an event of its own; a client of the other surfaces would read one as a piece of the answer, so theirs is a comment.
const ANTHROPIC_PING = `event: ping\ndata: {"type":"ping"}\n\n`;
const COMMENT_PING = ": ping\n\n";

// A reply's events, all at once or spread over `overMs`.
const send = async (response: ServerResponse, events: readonly string[], { overMs, until }: Pace, ping: string = COMMENT_PING): Promise<void> => {
    response.writeHead(200, EVENT_STREAM);
    for (const [at, event] of events.entries()) {
        if (overMs !== undefined && until !== undefined && at === Math.floor(events.length / 2)) {
            const pings = setInterval(() => response.write(ping), PING_MS);
            await until().finally(() => clearInterval(pings));
        }
        response.write(event);
        if (overMs !== undefined) {
            await sleep(overMs / events.length);
        }
    }
    response.end();
};

const sendSse = (response: ServerResponse, frames: readonly SseFrame[], pace: Pace, ping?: string): void =>
    void send(
        response,
        frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        pace,
        ping,
    );

// Chat Completions streams nameless frames and ends with a literal [DONE] instead of a typed event, so it can't share
// sendSse. A stream that merely stopped would hang the reader until a timeout.
const sendChatSse = (response: ServerResponse, chunks: readonly JsonValue[], pace: Pace): void =>
    void send(response, [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"], pace);

// The same answer whole, for a request that asked for no stream: the chunks put together, as the API itself would.
const sendChatWhole = (response: ServerResponse, chunks: readonly JsonValue[]): void => {
    // SAFETY: the chunks are chatChunks' own.
    const parts = chunks as unknown as readonly { readonly choices: readonly [{ readonly delta: { readonly content?: string; readonly tool_calls?: JsonValue }; readonly finish_reason: string | null }]; readonly usage?: JsonValue }[];
    const calls = parts.find(({ choices: [{ delta }] }) => delta.tool_calls !== undefined)?.choices[0].delta.tool_calls;
    const message = { role: "assistant", content: parts.map(({ choices: [{ delta }] }) => delta.content ?? "").join(""), ...(calls === undefined ? {} : { tool_calls: calls }) };
    const last = parts.at(-1);
    sendJson(response, 200, {
        id: "chatcmpl_whole",
        object: "chat.completion",
        created: 0,
        model: "fake-model",
        choices: [{ index: 0, message, finish_reason: last?.choices[0].finish_reason ?? "stop" }],
        usage: last?.usage ?? {},
    });
};

// Empty script answers with prose, so the simplest turn needs no script at all.
const stepFor = (script: readonly ScriptedStep[], index: number): ScriptedStep => script[Math.min(index, script.length - 1)] ?? { text: "ok" };

// Picks the shell form from the tools the request actually offered, not from test config, so one scripted command works
// across both model families. Prefers the flat form when both are offered: it has a schema, not just a script.
const shellCall = (request: ResponsesRequest, callId: string, command: string): JsonValue => {
    return hasTool(request, "exec_command") ? functionCall(callId, "exec_command", { cmd: command }) : execScriptCall(callId, command);
};

const framesFor = (step: ScriptedStep, index: number, request: ResponsesRequest): readonly SseFrame[] => {
    const id = `resp_${index + 1}`;
    const callId = `call_${index + 1}`;
    if (step.shell !== undefined) {
        return responseFrames(id, shellCall(request, callId, step.shell), step.usage ?? {});
    }
    if (step.call !== undefined) {
        return responseFrames(id, functionCall(callId, step.call.name, step.call.args, step.call.namespace), step.usage ?? {});
    }
    if (step.custom !== undefined) {
        return responseFrames(id, customToolCall(callId, step.custom.name, step.custom.input), step.usage ?? {});
    }
    const text = step.text ?? "ok";
    return responseFrames(id, assistantMessage(`msg_${index + 1}`, text), step.usage ?? {}, step.overMs === undefined ? [] : wordsOf(text));
};

// One chat tool call: the call as a delta.tool_calls fragment, then the finish that hands the turn to the tool.
const chatToolCall = (head: { readonly id: string }, index: number, name: string, args: JsonValue): readonly JsonValue[] => [
    {
        ...head,
        choices: [
            {
                index: 0,
                delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${index + 1}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
                finish_reason: null,
            },
        ],
    },
    { ...head, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
];

// Whether a chat-completions request offered a function by this name (its tools are `{ type, function: { name } }`).
const chatOffers = (request: ResponsesRequest, name: string): boolean => {
    const tools = (request as Record<string, unknown>)["tools"];
    return Array.isArray(tools) && tools.some((tool) => (tool as { function?: { name?: unknown } } | null)?.function?.name === name);
};

// OpenCode's dialect: tool calls arrive as delta.tool_calls fragments, and finish_reason ends the turn, not a typed
// event. id/created are fixed so a fixture diffs cleanly across CLI versions. A shell step is the caller's own shell tool,
// picked from what the request offered: `shell` in OpenCode 2, `exec_command` in a Codex whose Responses a translator puts
// as chat, else `bash` (OpenCode before 2, Pi).
const chatChunks = (step: ScriptedStep, index: number, request: ResponsesRequest): readonly JsonValue[] => {
    const id = `chatcmpl_${index + 1}`;
    const head = { id, object: "chat.completion.chunk", created: 0, model: "fake-model" };
    const said = (text: string): JsonValue[] =>
        (step.overMs === undefined ? [text] : wordsOf(text)).map((content) => ({ ...head, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] }));
    const first = step.text === undefined ? [] : said(step.text);
    if (step.shell !== undefined) {
        return chatOffers(request, "exec_command")
            ? [...first, ...chatToolCall(head, index, "exec_command", { cmd: step.shell })]
            : [...first, ...chatToolCall(head, index, chatOffers(request, "shell") ? "shell" : "bash", { command: step.shell })];
    }
    if (step.call !== undefined) {
        return [...first, ...chatToolCall(head, index, step.call.name, step.call.args)];
    }
    const { inputTokens: input = 1, outputTokens: output = 1 } = step.usage ?? {};
    return [
        ...said(step.text ?? "ok"),
        {
            ...head,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
        },
    ];
};

// The Claude Code CLI's own shell tool is `Bash`; any other call names its tool itself.
const anthropicReply = (step: ScriptedStep): AnthropicReply => {
    if (step.shell !== undefined) {
        return { tool: { name: "Bash", input: { command: step.shell } } };
    }
    if (step.call !== undefined) {
        return { tool: { name: step.call.name, input: step.call.args } };
    }
    return { text: step.text ?? "ok" };
};

// Chat Completions bodies are recorded in Responses shape: `messages` becomes `input` so the same readers (userMessages,
// etc.) work on both dialects, and every other field (tools, reasoning_effort) is kept as it was sent.
const chatRequest = (body: { readonly [key: string]: JsonValue }): ResponsesRequest => {
    const { messages, ...rest } = body;
    // SAFETY: a chat body's `messages` is a list of role/content records; content is read as text or as its JSON.
    const said = (messages ?? []) as readonly { readonly role?: string; readonly content?: JsonValue }[];
    return {
        ...rest,
        input: said.map((message) => ({
            type: "message",
            role: String(message.role),
            content: [{ type: "input_text", text: typeof message.content === "string" ? message.content : JSON.stringify(message.content) }],
        })),
    };
};

// One wire surface: the path that selects it, how its body is recorded, and how a step is streamed back on it.
interface Surface {
    readonly read: (body: { readonly [key: string]: JsonValue }) => ResponsesRequest;
    readonly send: (response: ServerResponse, step: ScriptedStep, index: number, request: ResponsesRequest) => void;
}

const SURFACES: readonly (readonly [string, Surface])[] = [
    ["/responses", { read: (body) => ({ ...body, input: Array.isArray(body["input"]) ? body["input"] : [] }), send: (response, step, index, request) => sendSse(response, framesFor(step, index, request), step) }],
    [
        "/chat/completions",
        {
            read: chatRequest,
            send: (response, step, index, request) => {
                const chunks = chatChunks(step, index, request);
                if ((request as Record<string, unknown>)["stream"] === false) {
                    sendChatWhole(response, chunks);
                    return;
                }
                sendChatSse(response, chunks, step);
            },
        },
    ],
    [
        "/messages",
        {
            read: anthropicRequest,
            send: (response, step, index) => {
                const { overMs, usage = {} } = step;
                sendSse(response, anthropicFrames(anthropicReply(step), index, usage, overMs === undefined ? undefined : wordsOf), step, ANTHROPIC_PING);
            },
        },
    ],
];

export const startFakeModel = async (options: FakeModelOptions = {}): Promise<FakeModel> => {
    const script = options.script ?? [];
    const requests: ResponsesRequest[] = [];
    const bearers: (string | undefined)[] = [];
    const betas: (string | undefined)[] = [];
    let answered = 0;

    const server: Server = createServer((request, response) => {
        void (async () => {
            const body = await readBody(request);
            const authorization = request.headers.authorization;
            const bearer = authorization?.startsWith("Bearer ") === true ? authorization.slice("Bearer ".length).trim() : undefined;
            const url = request.url ?? "";

            // Counting tokens is not a turn: a fixed answer, neither recorded nor charged a step of the script.
            if (url.includes("/count_tokens")) {
                sendJson(response, 200, { input_tokens: 1 });
                return;
            }

            const surface = SURFACES.find(([path]) => url.includes(path))?.[1];
            if (surface !== undefined) {
                // Bearer for the OpenAI surfaces and an Anthropic auth token, x-api-key for an Anthropic API key.
                const apiKey = request.headers["x-api-key"];
                const key = bearer ?? (Array.isArray(apiKey) ? apiKey[0] : apiKey);
                bearers.push(key);
                if (options.requireKey !== undefined && key !== options.requireKey) {
                    sendJson(response, 401, { error: { message: "fake-model: wrong or missing bearer", type: "invalid_request_error" } });
                    return;
                }
                // An unparsable body is the test's bug, not the CLI's; say so instead of a deep JSON-reviver stack
                // trace.
                let parsed: ResponsesRequest;
                try {
                    parsed = surface.read(JSON.parse(body) as { readonly [key: string]: JsonValue });
                } catch {
                    sendJson(response, 400, { error: { message: `fake-model could not parse a request body: ${body.slice(0, 200)}` } });
                    return;
                }
                requests.push(parsed);
                betas.push(request.headers["anthropic-beta"]?.toString());
                const index = answered;
                answered += 1;
                const step = options.respond?.(parsed) ?? stepFor(script, index);
                if (step.hang === true) {
                    return;
                }
                if (step.failWith !== undefined) {
                    for (const [name, value] of Object.entries(step.failWith.headers ?? {})) {
                        response.setHeader(name, value);
                    }
                    sendJson(response, step.failWith.status, step.failWith.body);
                    return;
                }
                surface.send(response, step, index, parsed);
                return;
            }

            // Several clients probe this before their first turn and read a 404 as unreachable rather than no listing.
            if (url.includes("/models")) {
                sendJson(response, 200, { object: "list", data: [{ id: "fake-model", object: "model", owned_by: "intentic" }] });
                return;
            }

            // Refuses by name rather than answering everything, so a CLI on the wrong surface fails with a readable
            // reason.
            sendJson(response, 404, { error: { message: `fake-model serves /v1/responses, /v1/chat/completions and /v1/messages, not ${url}` } });
        })();
    });

    await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        bearers,
        betas,
        close: () =>
            new Promise<void>((resolve, reject) => {
                // close() first, then the keep-alive sockets holding it open: the other order stops bun's listener twice.
                server.close((error) => (error === undefined ? resolve() : reject(error)));
                server.closeAllConnections();
            }),
    };
};
