import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { promptFingerprint } from "./prompt-fingerprint.js";

type InitMessage = Extract<SDKMessage, { type: "system"; subtype: "init" }>;

const init = (over: Partial<InitMessage> = {}): InitMessage =>
    ({
        type: "system",
        subtype: "init",
        claude_code_version: "3.1.0",
        model: "claude-opus-5-5",
        tools: ["Bash", "Read"],
        mcp_servers: [{ name: "ui", status: "connected" }],
        skills: ["lsp"],
        plugins: [],
        output_style: "default",
        ...over,
    }) as InitMessage;

describe("the prompt's fingerprint", () => {
    test("is the same for the same parts, and moves with the one that moved", () => {
        const options = { systemPrompt: "base", effort: "high" as const };
        const one = promptFingerprint(init(), options);
        expect(promptFingerprint(init(), options)).toEqual(one);
        const updated = promptFingerprint(init({ claude_code_version: "3.2.0" }), options);
        expect(updated.hash).not.toBe(one.hash);
        expect(Object.keys(one.parts).filter((part) => one.parts[part] !== updated.parts[part])).toEqual(["version"]);
    });

    test("costs a missing field its part, never the turn", () => {
        const partial = { type: "system", subtype: "init", model: "m" } as unknown as InitMessage;
        expect(promptFingerprint(partial, {}).parts).toMatchObject({ model: "m", version: "", tools: expect.any(String) });
    });
});
