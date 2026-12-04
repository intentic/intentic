import {
    baseInstructions,
    developerMessages,
    hasTool,
    type JsonValue,
    type ResponsesRequest,
    systemInstructions,
    toolNames,
    toolOutputs,
    userMessages,
} from "./responses.js";
import { startFakeModel } from "./server.js";

// A seam server: held to the bar of the CLI it stands in for. Covers the script machine and readers only; real-CLI
// conformance lives in _sandbox/sandbox/src/codex/codex-wire.e2e.test.ts.

const post = async (
    baseUrl: string,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> => {
    const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
};

// A minimal Responses body, the shape the readers below are asked about.
const body = (input: readonly unknown[]): unknown => ({ model: "fake", input });

// Decodes an SSE response's output items; reading the wire text directly risks a wrong backslash count passing as
// right.
const sentItems = (text: string): readonly Record<string, unknown>[] =>
    text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>)
        .filter((frame) => frame["type"] === "response.output_item.done")
        .map((frame) => frame["item"] as Record<string, unknown>);

test("a scripted turn answers in Responses SSE and records the body it was sent", async () => {
    const model = await startFakeModel({ script: [{ text: "hello from the script" }] });
    try {
        const { status, text } = await post(
            model.baseUrl,
            "/v1/responses",
            body([{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }]),
        );
        expect(status).toBe(200);
        expect(text).toContain("event: response.created");
        expect(text).toContain("event: response.completed");
        expect(text).toContain("hello from the script");
        expect(model.requests).toHaveLength(1);
        expect(userMessages(model.requests[0]!)).toEqual(["hi"]);
    } finally {
        await model.close();
    }
});

test("steps are consumed in order and the last one repeats", async () => {
    const model = await startFakeModel({ script: [{ shell: "/bin/echo one" }, { text: "finished" }] });
    try {
        const first = await post(model.baseUrl, "/v1/responses", { model: "fake", tools: [{ type: "function", name: "exec_command" }], input: [] });
        expect(first.text).toContain("function_call");
        expect(first.text).toContain("/bin/echo one");
        for (const _ of [0, 1, 2]) {
            const later = await post(model.baseUrl, "/v1/responses", body([]));
            expect(later.text).toContain("finished");
        }
        expect(model.requests).toHaveLength(4);
    } finally {
        await model.close();
    }
});

test("a shell step takes the flat exec_command form when the request offers it", async () => {
    const model = await startFakeModel({ script: [{ shell: "/bin/ls -la" }] });
    try {
        const request = { model: "fake", tools: [{ type: "function", name: "exec_command" }], input: [] };
        const { text } = await post(model.baseUrl, "/v1/responses", request);
        const item = sentItems(text).find((frame) => frame["type"] === "function_call");
        expect(item).toMatchObject({ name: "exec_command" });
        expect(JSON.parse(String(item!["arguments"]))).toEqual({ cmd: "/bin/ls -la" });
    } finally {
        await model.close();
    }
});

test("a shell step falls back to the exec script form when only the custom tool is offered", async () => {
    const model = await startFakeModel({ script: [{ shell: "/bin/ls -la" }] });
    try {
        const request = {
            model: "fake",
            input: [{ type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }] }] }],
        };
        const { text } = await post(model.baseUrl, "/v1/responses", request);
        const item = sentItems(text).find((frame) => frame["type"] === "custom_tool_call");
        expect(item).toMatchObject({ name: "exec" });
        expect(String(item!["input"])).toContain(`tools.exec_command({cmd: "/bin/ls -la"})`);
    } finally {
        await model.close();
    }
});

test("a call step names its namespace when it has one, and a custom step sends a freeform call's raw text", async () => {
    const patch = "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch";
    const model = await startFakeModel({
        script: [{ call: { namespace: "mcp__echo", name: "say", args: { text: "hi" } } }, { custom: { name: "apply_patch", input: patch } }, { call: { name: "view_image", args: {} } }],
    });
    try {
        const items: (Record<string, unknown> | undefined)[] = [];
        for (const _ of [0, 1, 2]) {
            items.push(sentItems((await post(model.baseUrl, "/v1/responses", body([]))).text)[0]);
        }
        expect(items[0]).toMatchObject({ type: "function_call", namespace: "mcp__echo", name: "say", arguments: JSON.stringify({ text: "hi" }) });
        expect(items[1]).toMatchObject({ type: "custom_tool_call", name: "apply_patch", input: patch });
        expect(items[2]).toMatchObject({ type: "function_call", name: "view_image" });
        expect(items[2]).not.toHaveProperty("namespace");
    } finally {
        await model.close();
    }
});

test("an execScript step escapes the command into valid JavaScript", async () => {
    const model = await startFakeModel({ script: [{ execScript: `/bin/echo "quoted"` }] });
    try {
        const { text } = await post(model.baseUrl, "/v1/responses", body([]));
        const item = sentItems(text).find((frame) => frame["type"] === "custom_tool_call");
        expect(item).toMatchObject({ name: "exec" });
        expect(String(item!["input"])).toBe(String.raw`const r = await tools.exec_command({cmd: "/bin/echo \"quoted\""}); text(r);`);
        // Also checks the escaped source actually parses as JavaScript.
        expect(() => new Function(`return async () => { ${String(item!["input"])} }`)).not.toThrow();
    } finally {
        await model.close();
    }
});

test("respond answers by what was asked, repeatably, and falls through to the script when it declines", async () => {
    const model = await startFakeModel({
        script: [{ text: "fallback" }],
        respond: (request) => (userMessages(request).join(" ").includes("banana") ? { text: "matched banana" } : undefined),
    });
    try {
        const ask = (text: string) =>
            post(model.baseUrl, "/v1/responses", body([{ type: "message", role: "user", content: [{ type: "input_text", text }] }]));
        expect((await ask("about banana please")).text).toContain("matched banana");
        // Called twice: a retry must get the same match, not consume the next step.
        expect((await ask("about banana please")).text).toContain("matched banana");
        expect((await ask("something else")).text).toContain("fallback");
    } finally {
        await model.close();
    }
});

test("a failWith step answers at the HTTP layer, which is how a rate limit or an outage is scripted", async () => {
    const model = await startFakeModel({ script: [{ failWith: { status: 429, body: { error: { message: "slow down" } } } }, { text: "recovered" }] });
    try {
        const refused = await post(model.baseUrl, "/v1/responses", body([]));
        expect(refused.status).toBe(429);
        expect(refused.text).toContain("slow down");
        const next = await post(model.baseUrl, "/v1/responses", body([]));
        expect(next.status).toBe(200);
        expect(next.text).toContain("recovered");
    } finally {
        await model.close();
    }
});

test("requireKey refuses a wrong bearer and records every bearer seen", async () => {
    const model = await startFakeModel({ requireKey: "right-token" });
    try {
        expect((await post(model.baseUrl, "/v1/responses", body([]), { authorization: "Bearer wrong-token" })).status).toBe(401);
        expect((await post(model.baseUrl, "/v1/responses", body([]), { authorization: "Bearer right-token" })).status).toBe(200);
        expect(model.bearers).toEqual(["wrong-token", "right-token"]);
    } finally {
        await model.close();
    }
});

test("the Anthropic surface answers /v1/messages, and an unknown path is refused by name", async () => {
    const model = await startFakeModel({ script: [{ text: "claude-shaped" }] });
    try {
        const messages = await post(model.baseUrl, "/v1/messages", { model: "fake-claude", messages: [] });
        expect(messages.status).toBe(200);
        expect(messages.text).toContain("event: message_start");
        expect(messages.text).toContain("claude-shaped");
        const missing = await post(model.baseUrl, "/v1/embeddings", {});
        expect(missing.status).toBe(404);
        expect(missing.text).toContain("/v1/embeddings");
    } finally {
        await model.close();
    }
});

// The Claude Code CLI's request read with the same readers as the other surfaces: system blocks as instructions, a
// string content as one text block, a tool call and its result as a call and an output.
test("an Anthropic body is recorded in Responses shape, every other field kept as sent", async () => {
    const model = await startFakeModel({ script: [{ text: "ok" }] });
    try {
        await post(model.baseUrl, "/v1/messages", {
            model: "claude-x",
            system: [{ type: "text", text: "base" }, { type: "text", text: "own" }],
            output_config: { effort: "high" },
            tools: [{ name: "Bash", input_schema: { type: "object" } }],
            messages: [
                { role: "user", content: "run it" },
                { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] },
                { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "a.txt" }] }] },
            ],
        });
        const recorded = model.requests[0]!;
        expect(baseInstructions(recorded)).toBe("base\nown");
        expect(userMessages(recorded)).toEqual(["run it"]);
        expect(toolNames(recorded)).toEqual(["Bash"]);
        expect([...toolOutputs(recorded)]).toEqual([["toolu_1", "a.txt"]]);
        expect(recorded["output_config"]).toEqual({ effort: "high" });
    } finally {
        await model.close();
    }
});

test("an Anthropic shell step is a Bash tool_use, a call step names its tool, and token counting spends no step", async () => {
    const model = await startFakeModel({ script: [{ shell: "echo hi", usage: { inputTokens: 7, outputTokens: 3 } }, { call: { name: "mcp__ui__ask", args: { q: "?" } } }] });
    try {
        const counted = await post(model.baseUrl, "/v1/messages/count_tokens", { model: "claude-x", messages: [] });
        expect(JSON.parse(counted.text)).toEqual({ input_tokens: 1 });
        const shell = await post(model.baseUrl, "/v1/messages", { model: "claude-x", messages: [] });
        expect(shell.text).toContain('"name":"Bash"');
        expect(shell.text).toContain('"partial_json":"{\\"command\\":\\"echo hi\\"}"');
        expect(shell.text).toContain('"stop_reason":"tool_use"');
        expect(shell.text).toContain('"input_tokens":7');
        const call = await post(model.baseUrl, "/v1/messages", { model: "claude-x", messages: [] });
        expect(call.text).toContain('"name":"mcp__ui__ask"');
        expect(model.requests).toHaveLength(2);
    } finally {
        await model.close();
    }
});

test("the Anthropic surface takes the key as x-api-key or a bearer, and refuses another", async () => {
    const model = await startFakeModel({ requireKey: "k" });
    try {
        expect((await post(model.baseUrl, "/v1/messages", { messages: [] }, { "x-api-key": "k" })).status).toBe(200);
        expect((await post(model.baseUrl, "/v1/messages", { messages: [] }, { authorization: "Bearer k" })).status).toBe(200);
        expect((await post(model.baseUrl, "/v1/messages", { messages: [] }, { "x-api-key": "other" })).status).toBe(401);
        expect(model.bearers).toEqual(["k", "k", "other"]);
    } finally {
        await model.close();
    }
});

// A stalled provider: the request is recorded, nothing comes back, and close() still ends the held connection.
test("a hang step records the request and never answers until the model closes", async () => {
    const model = await startFakeModel({ script: [{ hang: true }] });
    const pending = post(model.baseUrl, "/v1/responses", body([])).then(
        () => "answered",
        () => "cut",
    );
    const raced = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 300))]);
    expect(raced).toBe("still waiting");
    expect(model.requests).toHaveLength(1);
    await model.close();
    expect(await pending).toBe("cut");
});

test("the chat-completions surface streams nameless chunks and terminates with [DONE]", async () => {
    const model = await startFakeModel({ script: [{ text: "opencode-shaped" }] });
    try {
        const { status, text } = await post(model.baseUrl, "/v1/chat/completions", {
            model: "fake-model",
            messages: [{ role: "user", content: "hello there" }],
        });
        expect(status).toBe(200);
        expect(text).toContain("chat.completion.chunk");
        expect(text).toContain("opencode-shaped");
        expect(text).toContain('"finish_reason":"stop"');
        expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
        expect(text, "chat completions frames carry no event name").not.toContain("event: ");
        // Same reader works across dialects: a scenario asserts one way about either.
        expect(userMessages(model.requests[0]!)).toEqual(["hello there"]);
    } finally {
        await model.close();
    }
});

test("a chat-completions shell step arrives as a tool_calls delta, and a failWith still refuses", async () => {
    const model = await startFakeModel({ script: [{ shell: "/bin/echo hi" }, { failWith: { status: 500, body: { error: "boom" } } }] });
    try {
        const call = await post(model.baseUrl, "/v1/chat/completions", { model: "m", messages: [] });
        expect(call.text).toContain('"finish_reason":"tool_calls"');
        expect(call.text).toContain("/bin/echo hi");
        const refused = await post(model.baseUrl, "/v1/chat/completions", { model: "m", messages: [] });
        expect(refused.status).toBe(500);
    } finally {
        await model.close();
    }
});

// OpenCode 2 renamed its shell tool; a shell step calls whichever the request offered.
test("a chat-completions shell step calls OpenCode 2's shell tool when that is what the request offers", async () => {
    const model = await startFakeModel({ script: [{ shell: "/bin/echo hi" }] });
    try {
        const call = await post(model.baseUrl, "/v1/chat/completions", { model: "m", messages: [], tools: [{ type: "function", function: { name: "shell" } }] });
        expect(call.text).toContain('"name":"shell"');
    } finally {
        await model.close();
    }
});

// OpenCode's MCP tools are function tools like any other on the chat surface, named by OpenCode's own key.
test("a chat-completions call step arrives as a tool_calls delta naming that function and its arguments", async () => {
    const model = await startFakeModel({ script: [{ call: { name: "intentic_0123abcd_echo_say", args: { text: "hi" } } }] });
    try {
        const call = await post(model.baseUrl, "/v1/chat/completions", { model: "m", messages: [] });
        expect(call.text).toContain('"finish_reason":"tool_calls"');
        expect(call.text).toContain('"name":"intentic_0123abcd_echo_say"');
        expect(call.text).toContain(JSON.stringify(JSON.stringify({ text: "hi" })));
    } finally {
        await model.close();
    }
});

test("a model listing is answered rather than 404'd", async () => {
    const model = await startFakeModel();
    try {
        const response = await fetch(`${model.baseUrl}/v1/models`);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("fake-model");
    } finally {
        await model.close();
    }
});

test("the readers pull instructions, messages, tools and tool outputs out of an app-server body", () => {
    const request: ResponsesRequest = {
        model: "gpt-5-codex",
        instructions: "You are a coding agent running in the Codex CLI",
        tools: [
            { type: "function", name: "exec_command" },
            { type: "function", name: "request_user_input" },
            { type: "namespace", name: "image_gen", tools: [{ type: "function", name: "create" }] },
            { type: "web_search" },
        ],
        input: [
            { type: "message", role: "developer", content: [{ type: "input_text", text: "APPENDED <skills_instructions>" }] },
            { type: "message", role: "user", content: [{ type: "input_text", text: "do the thing" }] },
            { type: "function_call_output", call_id: "call_1", output: [{ type: "input_text", text: "SHIM-RAN-THIS" }] },
        ],
    };
    expect(baseInstructions(request)).toBe("You are a coding agent running in the Codex CLI");
    expect(developerMessages(request)).toEqual(["APPENDED <skills_instructions>"]);
    expect(userMessages(request)).toEqual(["do the thing"]);
    expect(toolNames(request)).toEqual(["exec_command", "request_user_input", "image_gen.create", "web_search"]);
    expect(toolOutputs(request).get("call_1")).toContain("SHIM-RAN-THIS");
});

test("systemInstructions and hasTool answer the same question on both model surfaces", () => {
    const flat: ResponsesRequest = {
        model: "gpt-5-codex",
        instructions: "You are a coding agent running in the Codex CLI",
        tools: [{ type: "function", name: "request_user_input" }],
        input: [],
    };
    const namespaced: ResponsesRequest = {
        model: "gpt-5.6-sol",
        input: [
            {
                type: "additional_tools",
                tools: [{ type: "namespace", name: "functions", tools: [{ type: "function", name: "request_user_input" }] }],
            },
            { type: "message", role: "developer", content: [{ type: "input_text", text: "You are Codex, an agent based on GPT-5" }] },
        ],
    };

    expect(systemInstructions(flat)).toContain("You are a coding agent");
    expect(systemInstructions(namespaced)).toContain("You are Codex");
    expect(hasTool(flat, "request_user_input")).toBe(true);
    expect(hasTool(namespaced, "request_user_input")).toBe(true);
    expect(hasTool(flat, "no_such_tool")).toBe(false);
    expect(hasTool(namespaced, "no_such_tool")).toBe(false);
    // user_input isn't request_user_input; a suffix match without the dot boundary would say it was.
    expect(hasTool(namespaced, "user_input")).toBe(false);
});

test("the instruction reader follows the last base-prompt replacement in a resumed thread", () => {
    const developer = (text: string) => ({ type: "message", role: "developer", content: [{ type: "input_text", text }] });
    const replacement = (text: string) => developer(`<model_instructions>\nThe following instructions replace the previous base instructions:\n\n${text}\n</model_instructions>`);
    const request: ResponsesRequest = {
        input: [
            developer("The first wording."),
            developer("Skills and standing instructions."),
            replacement("The second wording."),
            replacement("The third wording.\nWith another line."),
            developer("The collaboration mode is default."),
            { type: "message", role: "user", content: [{ type: "input_text", text: "<model_instructions>not a developer replacement</model_instructions>" }] },
        ],
    };
    expect(systemInstructions(request)).toBe("The third wording.\nWith another line.");
    expect(systemInstructions({ ...request, instructions: "The original top-level prompt." })).toBe("The third wording.\nWith another line.");
});

test("a resumed thread's latest base replacement supersedes its original developer message", () => {
    const developer = (text: string): JsonValue => ({ type: "message", role: "developer", content: [{ type: "input_text", text }] });
    const replacement = (text: string): JsonValue => developer(`<model_instructions>\nThe following instructions replace the previous base instructions:\n\n${text}\n</model_instructions>`);
    const request: ResponsesRequest = {
        model: "gpt-5.6-sol",
        input: [developer("The first wording."), replacement("The second wording."), replacement("The third wording."), developer("Other instructions.")],
    };
    expect(systemInstructions(request)).toBe("The third wording.");
    expect(systemInstructions({ ...request, input: [...request.input, replacement("")] })).toBe("");
});

test("a quoted replacement block does not replace the base prompt", () => {
    const request: ResponsesRequest = {
        instructions: "The base prompt.",
        input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: "Example:\n<model_instructions>\nThe following instructions replace the previous base instructions:\n\nQuoted.\n</model_instructions>" }] }],
    };
    expect(systemInstructions(request)).toBe("The base prompt.");
});

test("the tool reader also sees the namespaced additional_tools item that `codex exec` sends", () => {
    const request: ResponsesRequest = {
        model: "gpt-5-codex",
        input: [
            {
                type: "additional_tools",
                role: "developer",
                tools: [
                    {
                        type: "namespace",
                        name: "functions",
                        tools: [
                            { type: "custom", name: "exec" },
                            { type: "function", name: "request_user_input" },
                        ],
                    },
                ],
            },
            { type: "message", role: "developer", content: [{ type: "input_text", text: "You are Codex, an agent based on GPT-5" }] },
        ],
    };
    expect(toolNames(request)).toEqual(["functions.exec", "functions.request_user_input"]);
    // No top-level field here: the prompt lives in a developer message instead.
    expect(baseInstructions(request)).toBe("");
    expect(developerMessages(request)[0]).toContain("You are Codex");
});
