import { readRoleAnswer, sentenceAnswer, UnusableAnswerError } from "./role-answer.js";

// What counts as an answer. UnusableAnswerError means step over this reply; an ordinary Error means the model asked is
// itself down, which is remembered.

const read = (reply: string): string => readRoleAnswer(sentenceAnswer(`a session title`, (text) => text.trim().split(`\n`)[0]?.trim() ?? ``, 12), reply);

test("an ordinary reply comes back unwrapped, under a narrated tool call too", () => {
    expect(read(`Sandbox freezes · fix\n\nI named it that because…`)).toBe(`Sandbox freezes · fix`);
    expect(read(`[tool_call: glob for pattern '**']\nSandbox freezes · fix`)).toBe(`Sandbox freezes · fix`);
});

test.each([
    [`<tool_call>{"name":"Glob","arguments":{"pattern":"**"}}</tool_call>`, /tool call instead/],
    // A block's payload sits below the opener, so dropping just the opener leaves `glob('**')` standing.
    ["```tool_code\nglob('**')\n```", /tool call instead/],
    [`<tool_call>\n{"name":"Glob","arguments":{"pattern":"**"}}\n</tool_call>`, /tool call instead/],
    [`I need more context to name this session. What feature does it touch?`, /answered the asker/],
    [`Claude Haiku`, /answered the asker/],
    // Refused, not truncated: a fragment of a paragraph is no title.
    [`The session appears to be about investigating why some titles look wrong, though I would need more of the transcript`, /words where a session title takes at most 12/],
    [`   \n\n `, /answered with nothing/],
])("%j is a reply to step over", (reply, reason) => {
    expect(() => read(reply)).toThrow(UnusableAnswerError);
    expect(() => read(reply)).toThrow(reason);
});

test("a provider's failure sentence is a refusal to remember, not a reply to step over", () => {
    const failure = `Failed to authenticate. API Error: 401 OAuth access token has been revoked`;
    expect(() => read(failure)).toThrow(failure);
    expect(() => read(failure)).not.toThrow(UnusableAnswerError);
});
