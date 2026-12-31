import { waitFor } from "@intentic/testing/bun";
import { baseInstructions, type JsonValue, toolNames, toolOutputs, userMessages } from "./responses.js";
import { type FakeModel, startFakeModel } from "./server.js";

// The script machine; what the real CLIs make of it is the sandbox's own e2e tier's
// (_sandbox/sandbox/src/e2e).

let model: FakeModel;
const start = async (...options: Parameters<typeof startFakeModel>): Promise<void> => {
    model = await startFakeModel(...options);
};
afterEach(() => model.close());

const post = async (path: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> => {
    const response = await fetch(`${model.baseUrl}/v1/${path}`, { method: "POST", headers, body: JSON.stringify({ model: "fake", ...body }) });
    return { status: response.status, text: await response.text() };
};

// Every JSON frame of an SSE answer; the wire text itself risks a wrong backslash count passing as right.
const frames = (text: string): any[] =>
    text
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => JSON.parse(line.slice("data: ".length)));
const item = async (body?: Record<string, unknown>) => frames((await post("responses", body)).text).find((frame) => frame.type === "response.output_item.done").item;
const message = (role: string, text: string): JsonValue => ({ type: "message", role, content: [{ type: "input_text", text }] });

describe("the script", () => {
    test("steps are consumed in order, the last one repeating, and every body is recorded", async () => {
        await start({ script: [{ failWith: { status: 429, body: { error: "slow down" }, headers: { "retry-after": "7" } } }, { text: "finished" }] });
        expect(await post("responses", { input: [message("user", "hi")] })).toEqual({ status: 429, text: `{"error":"slow down"}` });
        for (const _ of [0, 1]) {
            expect((await item()).content).toEqual([{ type: "output_text", text: "finished" }]);
        }
        expect(model.requests.map(userMessages)).toEqual([["hi"], [], []]);
    });

    test("respond answers by what was asked, a retry included, and falls through to the script when it declines", async () => {
        await start({ script: [{ text: "fallback" }], respond: (request) => (userMessages(request).includes("banana") ? { text: "matched" } : undefined) });
        const said: string[] = [];
        for (const asked of ["banana", "banana", "else"]) {
            said.push((await item({ input: [message("user", asked)] })).content[0].text);
        }
        expect(said).toEqual(["matched", "matched", "fallback"]);
    });

    test.each(["messages", "chat/completions", "responses"])("until holds the rest of an answer said over a time on %s, and lets it go on whole", async (surface) => {
        const gate = Promise.withResolvers<void>();
        let waits = 0;
        const until = (): Promise<void> => {
            waits += 1;
            return gate.promise;
        };
        await start({ respond: () => ({ text: "one two three", overMs: 5, until }) });
        const response = await fetch(`${model.baseUrl}/v1/${surface}`, { method: "POST", body: JSON.stringify({ model: "fake" }) });
        let text = "";
        let over = false;
        const answer = (async () => {
            for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
                text += chunk;
            }
            over = true;
        })();
        // A ping has to leave the answer as it is.
        await waitFor(() => expect(text).toContain("ping"), { timeout: 5_000 });
        expect(over).toBe(false);
        gate.resolve();
        await answer;
        const said = [...text.matchAll(/"(?:text|content|delta)":"((?:one|two|three) ?)"/gu)].map(([, word]) => word);
        expect(said).toEqual(["one ", "two ", "three"]);
        expect(waits).toBe(1);
    });

    test("port is the one it listens on", async () => {
        await start();
        const port = Number(new URL(model.baseUrl).port);
        await model.close();
        await start({ port });
        expect(new URL(model.baseUrl).port).toBe(String(port));
    });

    test("a hang step records the request and never answers until the model closes", async () => {
        await start({ script: [{ hang: true }] });
        const pending = post("responses").then(
            () => "answered",
            () => "cut",
        );
        await waitFor(() => expect(model.requests).toHaveLength(1));
        await model.close();
        expect(await pending).toBe("cut");
        // One for afterEach to close.
        await start();
    });

    test("requireKey takes a bearer or an x-api-key, refuses any other, and every key seen is recorded", async () => {
        await start({ requireKey: "k" });
        const statuses = [];
        for (const headers of [{ authorization: "Bearer k" }, { "x-api-key": "k" }, { authorization: "Bearer other" }]) {
            statuses.push((await post("messages", { messages: [] }, headers as Record<string, string>)).status);
        }
        expect([statuses, model.bearers]).toEqual([[200, 200, 401], ["k", "k", "other"]]);
    });

    test("a model listing is answered, and an unknown path refused by name", async () => {
        await start();
        expect(await (await fetch(`${model.baseUrl}/v1/models`)).json()).toMatchObject({ data: [{ id: "fake-model" }] });
        expect(await post("embeddings")).toMatchObject({ status: 404, text: expect.stringContaining("/v1/embeddings") });
    });
});

describe("the Responses surface", () => {
    test("a shell step takes the form the request offers: exec_command, or else the exec script", async () => {
        await start({ script: [{ shell: `/bin/echo "hi"` }] });
        const flat = await item({ tools: [{ type: "function", name: "exec_command" }] });
        expect([flat.name, JSON.parse(flat.arguments)]).toEqual(["exec_command", { cmd: `/bin/echo "hi"` }]);
        const scripted = await item({ input: [{ type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }] }] }] });
        expect([scripted.name, scripted.input]).toEqual(["exec", String.raw`const r = await tools.exec_command({cmd: "/bin/echo \"hi\""}); text(r);`]);
    });

    test("a call step names its namespace when it has one, and a custom step sends a freeform call's raw text", async () => {
        const patch = "*** Begin Patch\n*** End Patch";
        await start({ script: [{ call: { namespace: "mcp__echo", name: "say", args: { text: "hi" } } }, { custom: { name: "apply_patch", input: patch } }, { call: { name: "view_image", args: {} } }] });
        expect(await item()).toMatchObject({ type: "function_call", namespace: "mcp__echo", name: "say", arguments: `{"text":"hi"}` });
        expect(await item()).toMatchObject({ type: "custom_tool_call", name: "apply_patch", input: patch });
        expect(await item()).not.toHaveProperty("namespace");
    });
});

describe("the Anthropic surface", () => {
    test("a body is recorded in Responses shape, every other field kept as sent", async () => {
        await start();
        await post("messages", {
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
        expect([baseInstructions(recorded), userMessages(recorded), toolNames(recorded), [...toolOutputs(recorded)]]).toEqual(["base\nown", ["run it"], ["Bash"], [["toolu_1", "a.txt"]]]);
        expect(recorded["output_config"]).toEqual({ effort: "high" });
    });

    test("steps are answered as prose or a tool_use, and token counting spends none of them", async () => {
        await start({ script: [{ shell: "echo hi", usage: { inputTokens: 7 } }, { call: { name: "mcp__ui__ask", args: { q: "?" } } }, { text: "done" }] });
        expect((await post("messages/count_tokens")).text).toBe(`{"input_tokens":1}`);
        const answers = [];
        for (const _ of [0, 1, 2]) {
            const [started, opened, delta, , ended] = frames((await post("messages")).text);
            answers.push([started.message.usage.input_tokens, opened.content_block.name, delta.delta.partial_json ?? delta.delta.text, ended.delta.stop_reason]);
        }
        expect(answers).toEqual([
            [7, "Bash", `{"command":"echo hi"}`, "tool_use"],
            [1, "mcp__ui__ask", `{"q":"?"}`, "tool_use"],
            [1, undefined, "done", "end_turn"],
        ]);
    });
});

test("a paced step says its prose a word at a time on every surface", async () => {
    await start({ script: [{ text: "one two three", overMs: 30 }] });
    const responses = frames((await post("responses")).text);
    expect(responses.flatMap((frame) => (frame.type === "response.output_text.delta" ? [frame.delta] : []))).toEqual(["one ", "two ", "three"]);
    // The item whole at the end, as an answer said at once has it.
    expect(responses.at(-2).item.content).toEqual([{ type: "output_text", text: "one two three" }]);
    const chat = frames((await post("chat/completions")).text);
    expect(chat.slice(0, -1).map((chunk) => chunk.choices[0].delta.content)).toEqual(["one ", "two ", "three"]);
    const messages = frames((await post("messages")).text);
    expect(messages.flatMap((frame) => (frame.type === "content_block_delta" ? [frame.delta.text] : []))).toEqual(["one ", "two ", "three"]);
});

test("a chat completion with prose and a call says the prose, then calls", async () => {
    await start({ script: [{ text: "let me look", shell: "ls", overMs: 30 }] });
    const chunks = frames((await post("chat/completions")).text).map(({ choices }) => [choices[0].delta.content ?? choices[0].delta.tool_calls?.[0].function.name, choices[0].finish_reason]);
    expect(chunks).toEqual([["let ", null], ["me ", null], ["look", null], ["bash", null], [undefined, "tool_calls"]]);
});

test("the chat-completions surface streams nameless chunks ending in [DONE], a shell step calling the shell tool on offer", async () => {
    await start({ script: [{ text: "opencode-shaped" }, { shell: "ls" }, { shell: "ls" }, { shell: "ls" }, { call: { name: "echo_say", args: { text: "hi" } } }] });
    const { text } = await post("chat/completions", { messages: [{ role: "user", content: "hello there" }] });
    expect(text).not.toContain("event: ");
    expect(text).toEndWith("data: [DONE]\n\n");
    expect(frames(text).map((chunk) => [chunk.choices[0].delta.content, chunk.choices[0].finish_reason])).toEqual([["opencode-shaped", null], [undefined, "stop"]]);
    // The same readers work across dialects.
    expect(userMessages(model.requests[0]!)).toEqual(["hello there"]);
    const calls = [];
    // OpenCode 2 renamed its shell tool, and Codex's comes through a translator.
    for (const tools of [[], [{ type: "function", function: { name: "shell" } }], [{ type: "function", function: { name: "exec_command" } }], []]) {
        const [call, ended] = frames((await post("chat/completions", { tools })).text);
        const { name, arguments: args } = call.choices[0].delta.tool_calls[0].function;
        calls.push([name, args, ended.choices[0].finish_reason]);
    }
    expect(calls).toEqual([["bash", `{"command":"ls"}`, "tool_calls"], ["shell", `{"command":"ls"}`, "tool_calls"], ["exec_command", `{"cmd":"ls"}`, "tool_calls"], ["echo_say", `{"text":"hi"}`, "tool_calls"]]);
});

test("a chat completion asked for with no stream comes whole", async () => {
    await start({ script: [{ text: "one two", overMs: 1_000 }, { call: { name: "get_weather", args: { city: "Paris" } } }] });
    const answers = [];
    for (let turn = 0; turn < 2; turn += 1) {
        const { choices } = JSON.parse((await post("chat/completions", { stream: false })).text);
        answers.push([choices[0].message.content, choices[0].message.tool_calls?.[0].function, choices[0].finish_reason]);
    }
    expect(answers).toEqual([
        ["one two", undefined, "stop"],
        ["", { name: "get_weather", arguments: `{"city":"Paris"}` }, "tool_calls"],
    ]);
});
