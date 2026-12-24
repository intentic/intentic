import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { HeldReason, HeldTurn } from "../turn/holds/held-turn.js";
import { createAnswerResettle, createTurnFrames, type TurnFrames } from "./frame-reducers.js";

const edit: AgentEvent = { kind: "tool_call", id: "e", name: "Edit", category: "edit", status: "completed", locations: [{ path: "/work/a.ts" }] };
const folded = (...stream: AgentEvent[]): TurnFrames => {
    const frames = createTurnFrames(WORKSPACE_ROOT, "resumed", 42);
    for (const event of stream) {
        frames.note(event);
    }
    return frames;
};

test("a turn's frames fold into every reading and ledger at once, and say which frame was the first answer", () => {
    const frames = createTurnFrames(WORKSPACE_ROOT, "resumed", 42);
    const nothing = frames.readings();
    expect(nothing).toMatchObject({ sessionId: "resumed", usage: undefined, checklist: undefined, silence: { answered: false } });
    const stream: AgentEvent[] = [
        { kind: "session", sessionId: "s-1" },
        { kind: "rate_limit_info", status: "allowed", resetsAt: 50 },
        { kind: "tool_call_update", id: "0", status: "in_progress" },
        { kind: "delta", text: "hello" },
        edit,
        { kind: "todos", items: [{ content: "a", status: "in_progress" }] },
        { kind: "usage", costUsd: 0.25, inputTokens: 100, numTurns: 1 },
        { kind: "compact", trigger: "auto" },
        { kind: "context_usage", tokens: 9, contextWindow: 90 },
        { kind: "error", code: "rate_limit", message: "first" },
        // A steer is a second turn inside the same one, a failure can come twice, and a reading naming no reset keeps the last.
        { kind: "usage", costUsd: 0.5, outputTokens: 7, numTurns: 1 },
        { kind: "error", message: "stopped" },
        { kind: "rate_limit_info", status: "rejected" },
        // An advisory is no failure: counted as one, a turn that went on and answered ends as errored.
        { kind: "error", code: "codex-advisory", message: "metadata not found" },
    ];

    // The first answer reports the turn's opening as when its request went out.
    expect(stream.flatMap<unknown>((event) => frames.note(event) ?? [event.kind])).toStrictEqual(stream.map((event) => (event.kind === "delta" ? 42 : event.kind)));
    expect(frames.readings()).toStrictEqual({
        sessionId: "s-1",
        usage: { kind: "usage", costUsd: 0.75, inputTokens: 100, outputTokens: 7, numTurns: 2 },
        silence: { proseChars: 5, kinds: new Set(stream.map(({ kind }) => kind)), answered: true },
        checklist: [{ content: "a", status: "in_progress" }],
        compactions: 1,
        context: { kind: "context_usage", tokens: 9, contextWindow: 90 },
        failure: { code: undefined, message: "stopped" },
        limitReset: 50,
        held: undefined,
        openedAt: 42,
    });
    expect(frames.verification.edited()).toStrictEqual(["/work/a.ts"]);
    // An earlier reading is not rewritten by later frames.
    expect(nothing.silence.kinds.size).toBe(0);
});

// The call ledger is runtime-neutral; what the fold decides is which frames are calls and which report a failure.
test("a call counts once however many updates follow it, and a failure once however often it is reported", () => {
    const { metrics } = folded(
        { kind: "tool_call", id: "l", name: "Bash", category: "execute", status: "pending", target: "ls" },
        { kind: "tool_call_update", id: "l", status: "completed" },
        { kind: "tool_call", id: "b", name: "Bash", category: "execute", status: "pending", target: "pnpm build" },
        { kind: "tool_call_update", id: "b", status: "failed" },
        { kind: "tool_call_update", id: "b", status: "failed" },
    );
    expect(metrics.calls()).toBe(2);
    expect(metrics.reading([])).toMatchObject({ failedCalls: 1 });
});

// A limit or an outage the harness rode out is over once the provider answers; every other hold stands.
test.each<[string, HeldReason, AgentEvent, HeldReason | undefined]>([
    ["prose rides out a limit", "limit", { kind: "delta", text: "back" }, undefined],
    ["a tool call rides out an outage", "outage", edit, undefined],
    ["a usage frame proves nothing", "limit", { kind: "usage", costUsd: 1 }, "limit"],
    ["a refused credential stays refused", "auth", { kind: "delta", text: "back" }, "auth"],
    ["a stopped turn stays held", "stopped", { kind: "thinking", text: "again" }, "stopped"],
])("held: %s", (_case, reason, event, after) => {
    const frames = folded();
    // SAFETY: a hold carrying only what every wall's carries is one any wall makes, whichever reason it names.
    frames.hold({ input: { prompt: "go", conversationId: "c-1" }, reason, ran: false } as HeldTurn);
    frames.note(event);
    expect(frames.readings().held?.reason).toBe(after);
});

/* 2026-10-19: a refusal filed while a request was in flight was settled by that request's answer, and the turns refused
   after it found nothing on file. So an answer says when its request went out: the last tool result before it. */
test("a running turn's later answers re-settle at most once a minute, each naming when its request went out", () => {
    const tool = { kind: "tool_call_update", id: "t", status: "completed" } as const;
    const said = { kind: "delta", text: "ok" } as const;
    const { note } = createAnswerResettle();
    const later = 120_000;
    const walk: [AgentEvent, number, number | undefined][] = [
        [tool, 0, undefined],
        // The first answer is TurnFrames.note's to report; this one starts the clock.
        [said, 0, undefined],
        // Streaming on without a tool result in between is the same reply.
        [said, later, undefined],
        [tool, later, undefined],
        [tool, later + 100, undefined],
        // A subagent's narration answers no request of the turn's own.
        [{ ...said, parentToolUseId: "p" }, later + 200, undefined],
        [said, later + 9_000, later + 100],
        // Within the minute: nothing more.
        [tool, later + 9_001, undefined],
        [said, later + 9_002, undefined],
    ];
    expect(walk.map(([event, at]) => note(event, at))).toStrictEqual(walk.map(([, , settles]) => settles));
});
