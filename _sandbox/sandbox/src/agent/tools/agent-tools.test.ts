import { internalTools, mcpServersOf } from "./agent-tools.js";

const encode = (tools: unknown): string => Buffer.from(JSON.stringify(tools)).toString("base64");

test("internalTools decodes the base64 JSON the provider forwards, none when absent, and throws on a malformed payload", () => {
    expect([internalTools(undefined), internalTools("")]).toEqual([[], []]);
    const tool = { name: "obs", url: "https://signoz.example.com/mcp", token: "tok" };
    expect(internalTools(encode([tool]))).toEqual([tool]);
    // A provisioning bug, never silently dropped.
    expect(() => internalTools(encode([{ url: "https://x/mcp" }]))).toThrow();
});

test("each tool is a remote http server with its own bearer, if it has one; a later same-named one wins", () => {
    // No `alwaysLoad`: pinned, a connected computer's 25 schemas rode every call and were reached in 5% of sessions.
    expect(
        mcpServersOf([
            { name: "obs", url: "https://internal/mcp", token: "a" },
            { name: "pub", url: "https://pub.example.com/mcp" },
            { name: "obs", url: "https://external/mcp", token: "b" },
        ]),
    ).toEqual({
        obs: { type: "http", url: "https://external/mcp", headers: { Authorization: "Bearer b" } },
        pub: { type: "http", url: "https://pub.example.com/mcp" },
    });
});
