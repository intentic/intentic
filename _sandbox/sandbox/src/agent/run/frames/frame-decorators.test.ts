import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { decorateFrame, silentEnding, withSilentEnding } from "./frame-decorators.js";
import { createTurnFrames } from "./frame-reducers.js";

const attribution = { account: "acct-1", actor: "ada@example.com" };
const turn = { attribution, provider: "claude", oauth: true };
const context: AgentEvent = { kind: "context_usage", tokens: 1, contextWindow: 9, cachedAt: 100 };

test.each<[string, AgentEvent, Parameters<typeof decorateFrame>[1], object]>([
    ["what a turn cost names who ran it and who asked", { kind: "usage", costUsd: 1 }, turn, { kind: "usage", costUsd: 1, ...attribution }],
    ["an allowance reading, over the account the runtime named", { kind: "account_usage", windows: [], account: "runtime" }, turn, { kind: "account_usage", windows: [], ...attribution }],
    // A turn moved off a refused API key (key-move.ts) runs on another provider than the window asked for.
    ["a session names the provider the turn ran on too", { kind: "session", sessionId: "s" }, turn, { kind: "session", sessionId: "s", ...attribution, provider: "claude" }],
    ["with no account to name, the runtime's own stands", { kind: "session", sessionId: "s", account: "runtime" }, { ...turn, attribution: {} }, { kind: "session", sessionId: "s", account: "runtime", provider: "claude" }],
    ["a subscription's cache instant gets its hour", context, turn, { ...context, cacheTtlMs: 3_600_000 }],
    ["a spawned child's gets five minutes", context, { ...turn, spawned: true }, { ...context, cacheTtlMs: 300_000 }],
])("a frame on its way out: %s", (_case, event, on, out) => {
    expect(decorateFrame(event, on)).toStrictEqual(out as AgentEvent);
});

test("prose goes out untouched", () => {
    const delta: AgentEvent = { kind: "delta", text: "hi" };
    expect(decorateFrame(delta, turn)).toBe(delta);
});

const read: AgentEvent = { kind: "tool_call", id: "1", name: "Read", category: "read", status: "completed" };
const edit: AgentEvent = { kind: "tool_call", id: "2", name: "Edit", category: "edit", status: "completed", locations: [{ path: "/work/a.ts" }] };

// A turn that worked and told nobody is otherwise indistinguishable from a finished one.
test.each<[string, AgentEvent[], boolean, RegExp | undefined]>([
    ["is said, with the calls it made", [read], false, /1 tool call and then a stop/u],
    ["is said of one that never got past a thought", [{ kind: "thinking", text: "hm" }], false, /started and then stopped/u],
    ["is none for a turn the user stopped", [read], true, undefined],
    ["is none for one that already failed", [read, { kind: "error", message: "died" }], false, undefined],
    ["is none for one never answered", [{ kind: "session", sessionId: "s" }], false, undefined],
    ["is none once a file changed", [edit], false, undefined],
    ["is none once it spoke", [read, { kind: "delta", text: "x" }], false, undefined],
    ["is none once it parked on a card", [read, { kind: "question", requestId: "q", questions: [] }], false, undefined],
])("a silent ending %s", (_case, stream, aborted, sentence) => {
    const frames = createTurnFrames(WORKSPACE_ROOT, undefined);
    for (const event of stream) {
        frames.note(event);
    }
    const said = silentEnding(frames, aborted);
    expect(sentence === undefined ? said : sentence.test(said ?? "")).toBe(sentence === undefined ? undefined : true);
});

test.each([
    ["just ahead of done, in the sandbox's own words and uncoded", "nothing to show", [{ kind: "error", message: "nothing to show", own: true }]],
    ["not at all when the turn was not silent", undefined, []],
] as const)("a silent ending goes out %s", async (_case, message, injected) => {
    async function* stream(): AsyncGenerator<AgentEvent> {
        yield { kind: "delta", text: "x" };
        yield { kind: "done" };
    }
    expect(await Array.fromAsync(withSilentEnding(stream(), () => message))).toStrictEqual([{ kind: "delta", text: "x" }, ...injected, { kind: "done" }]);
});
