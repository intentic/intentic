import { MistralChatSchema, toMistralChat } from "./mistral-chat.js";

// The request CLIProxyAPI 8.1 writes for a Claude Code turn, rewritten for Mistral's strict reading of it.

const LARGE = { levels: ["low", "medium", "high"], reasons: true };
const PLAIN = { levels: [], reasons: false };
const rewritten = (body: object, model: { readonly levels: readonly string[]; readonly reasons: boolean } = LARGE) =>
    toMistralChat(MistralChatSchema.parse({ model: "mistral-large-4-0", messages: [], ...body }), model);

const call = (id: string) => ({ id, type: "function", function: { name: "Bash", arguments: "{}" } });

test("an earlier turn's thinking goes back as one part ahead of what the message said", () => {
    const { messages } = rewritten({
        messages: [
            { role: "user", content: "list the files" },
            { role: "assistant", content: "Listing them.", reasoning_content: "need a shell", tool_calls: [call("abcDEF123")] },
            { role: "tool", tool_call_id: "abcDEF123", content: "a.txt" },
            { role: "assistant", content: [{ type: "text", text: "One file." }], reasoning_content: "only one" },
            { role: "assistant", content: null, reasoning_content: "again", tool_calls: [call("abcDEF124")] },
        ],
    });
    const thought = (text: string) => ({ type: "thinking", thinking: [{ type: "text", text }] });
    expect(messages).toEqual([
        { role: "user", content: "list the files" },
        { role: "assistant", content: [thought("need a shell"), { type: "text", text: "Listing them." }], tool_calls: [call("abcDEF123")] },
        { role: "tool", tool_call_id: "abcDEF123", content: "a.txt" },
        { role: "assistant", content: [thought("only one"), { type: "text", text: "One file." }] },
        { role: "assistant", content: [thought("again")], tool_calls: [call("abcDEF124")] },
    ]);
});

// As the translator writes a Responses history, Muse Code's: such a message has no `content` at all.
test("an answer that was a tool call alone keeps its call, with what was thought ahead of it", () => {
    const messages = [{ role: "assistant", reasoning_content: "need a shell", tool_calls: [call("abcDEF123")] }];
    expect(rewritten({ messages }).messages).toEqual([{ role: "assistant", content: [{ type: "thinking", thinking: [{ type: "text", text: "need a shell" }] }], tool_calls: [call("abcDEF123")] }]);
    expect(rewritten({ messages }, PLAIN).messages).toEqual([{ role: "assistant", tool_calls: [call("abcDEF123")] }]);
});

test("a model that does not reason is sent no thinking and no effort", () => {
    const sent = rewritten({ reasoning_effort: "high", messages: [{ role: "assistant", content: "Done.", reasoning_content: "from another model" }] }, PLAIN);
    expect(sent).toEqual({ model: "mistral-large-4-0", messages: [{ role: "assistant", content: "Done." }] });
});

test("an effort the model takes is kept, any other left to its default", () => {
    expect(rewritten({ reasoning_effort: "medium" })).toMatchObject({ reasoning_effort: "medium" });
    expect(rewritten({ reasoning_effort: "xhigh" })).not.toHaveProperty("reasoning_effort");
});

test("a call begun on another provider and its result still name each other, by an id Mistral takes", () => {
    const history = { messages: [{ role: "assistant", content: "", tool_calls: [call("toolu_01AbCdEfGhIjKlMnOp"), call("call_2")] }, { role: "tool", tool_call_id: "toolu_01AbCdEfGhIjKlMnOp", content: "ok" }, { role: "tool", tool_call_id: "call_2", content: "ok" }] };
    const [asked, first, second] = rewritten(history).messages;
    const ids = asked?.tool_calls?.map((made) => made.id);
    expect([first, second].map((result) => result?.tool_call_id)).toEqual([...(ids ?? [])]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids ?? []) {
        expect(id).toMatch(/^[a-zA-Z0-9]{9}$/);
    }
    // The next request says the same again, so Mistral's prompt cache still matches.
    expect(rewritten(history).messages).toEqual(rewritten(history).messages);
});

test("an answer stopped before its first word is left out, and nothing else of the request is touched", () => {
    const rest = { stream: true, stream_options: { include_usage: true }, tools: [{ type: "function", function: { name: "Bash", parameters: {} } }], max_tokens: 8 };
    const messages = [
        { role: "system", content: "Be brief." },
        { role: "assistant", content: "" },
        { role: "assistant", content: null, reasoning_content: "  ", tool_calls: [] },
        { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] },
    ];
    expect(rewritten({ ...rest, messages })).toEqual({ model: "mistral-large-4-0", ...rest, messages: [messages[0]!, messages[3]!] });
});
