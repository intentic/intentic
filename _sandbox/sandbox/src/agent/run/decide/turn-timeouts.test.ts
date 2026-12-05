import { LOCAL_FIRST_TOKEN_MS, LOCAL_SILENCE_MS, localTimeoutEnv, turnTimeoutsOf } from "./turn-timeouts.js";

test("a local server gets fifteen minutes to its first token, and the daemon's own watchdogs stand back past that", () => {
    expect(LOCAL_FIRST_TOKEN_MS).toBe(15 * 60_000);
    expect(LOCAL_SILENCE_MS).toBeGreaterThan(LOCAL_FIRST_TOKEN_MS);
});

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

test("the Claude Code CLI waits the local window for headers and between stream events; a cloud turn's env is untouched", () => {
    expect(localTimeoutEnv("local")).toEqual({ API_TIMEOUT_MS: "900000", CLAUDE_STREAM_IDLE_TIMEOUT_MS: "900000" });
    expect(localTimeoutEnv(undefined)).toEqual({});
});
