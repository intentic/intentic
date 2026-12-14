import { callPartOf, spokenDuration, turnTimeOf, turnTimeSentence } from "./turn-time.js";

const S = 1000;

test("a turn that called nothing spent its whole run on the model, and its preparation in the sandbox", () => {
    expect(turnTimeOf({ from: 0, runtimeAt: 3 * S, until: 60 * S, calls: [] })).toEqual({ wallMs: 60 * S, parts: { model: 57 * S, sandbox: 3 * S } });
});

test("a moment two calls share is filed under the one that holds the turn most", () => {
    const time = turnTimeOf({
        from: 0,
        until: 100 * S,
        calls: [
            { name: "Bash", category: "execute", startedAt: 10 * S, endedAt: 40 * S },
            // Asked while the build ran: those 10 s were the person's, not the build's.
            { name: "AskUserQuestion", category: "other", startedAt: 30 * S, endedAt: 50 * S },
            { name: "mcp__subagents__wait", category: "other", startedAt: 60 * S, endedAt: 90 * S },
            { name: "Read", category: "read", startedAt: 70 * S, endedAt: 71 * S },
        ],
    });
    expect(time.parts).toEqual({ model: 30 * S, commands: 20 * S, person: 20 * S, delegated: 30 * S });
    expect(time.wallMs).toBe(100 * S);
    expect(time.slowest?.map((call) => call.name)).toEqual(["Bash", "mcp__subagents__wait", "AskUserQuestion"]);
});

test("what the daemon measured beside the calls is carved out of the part it happened in, never added", () => {
    const time = turnTimeOf({
        from: 0,
        until: 100 * S,
        calls: [{ name: "Bash", category: "execute", startedAt: 20 * S, endedAt: 80 * S }],
        providerWaitMs: 15 * S,
        turnHooksMs: 5 * S,
        memoryWaitMs: 45 * S,
        callHooksMs: 2 * S,
    });
    expect(time.parts).toEqual({ model: 20 * S, provider: 15 * S, commands: 13 * S, memory: 45 * S, sandbox: 7 * S });
    expect(Object.values(time.parts).reduce<number>((sum, part) => sum + (part ?? 0), 0)).toBe(time.wallMs);
});

test("a call that never answered ran until the turn ended, and none counts before the runtime started", () => {
    const time = turnTimeOf({ from: 0, runtimeAt: 10 * S, until: 40 * S, calls: [{ name: "Bash", category: "execute", startedAt: 5 * S }] });
    expect(time.parts).toEqual({ commands: 30 * S, sandbox: 10 * S });
});

test("calls are told apart by the names every runtime gives them", () => {
    expect(callPartOf({ name: "mcp__ui__ask_page" })).toBe("person");
    expect(callPartOf({ name: "mcp__terminal__request_help" })).toBe("person");
    expect(callPartOf({ name: "Agent" })).toBe("delegated");
    expect(callPartOf({ name: "subagents.wait" })).toBe("delegated");
    expect(callPartOf({ name: "mcp__subagents__spawn" })).toBe("tools");
    expect(callPartOf({ name: "Bash", category: "execute" })).toBe("commands");
});

test("the sentence names the parts that mattered, largest first", () => {
    expect(turnTimeSentence({ wallMs: 24 * 60 * S, parts: { model: 1040 * S, delegated: 245 * S, commands: 115 * S, tools: 40 * S } })).toBe(
        "Took 24m: model 72%, waiting on subagents 17%, commands 8%",
    );
    expect(spokenDuration(65 * 60 * S)).toBe("1h 5m");
    expect(spokenDuration(42 * S)).toBe("42s");
});
