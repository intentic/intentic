import { turnTimeoutsOf } from "./turn-timeouts.js";

test.each([
    ["Ollama through Docker's host name", "http://host.docker.internal:11434/v1"],
    ["LM Studio on a private address", "http://192.168.1.20:1234/v1"],
    ["llama.cpp on loopback", "http://127.0.0.1:8080"],
])("a turn on %s runs on local timeouts, whatever profile an override chose", (_label, baseUrl) => {
    expect(turnTimeoutsOf("strong", { baseUrl })).toBe("local");
    expect(turnTimeoutsOf(undefined, { baseUrl })).toBe("local");
});

test("the sandbox's own llama-server and a lean profile run on local timeouts; a hosted endpoint and a first-party turn do not", () => {
    expect(turnTimeoutsOf("standard", { baseUrl: "http://127.0.0.1:39000", managed: true })).toBe("local");
    // Lean for a small window on a hosted server still reads the prompt as slowly as its row says.
    expect(turnTimeoutsOf("lean", { baseUrl: "https://openrouter.ai/api/v1" })).toBe("local");
    expect(turnTimeoutsOf("standard", { baseUrl: "https://openrouter.ai/api/v1" })).toBeUndefined();
    expect(turnTimeoutsOf("strong", undefined)).toBeUndefined();
    expect(turnTimeoutsOf(undefined, undefined)).toBeUndefined();
});
