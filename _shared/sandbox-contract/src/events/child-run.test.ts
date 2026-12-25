import type { ChildAgentAsk } from "./requests.js";
import type { TranscriptPermission } from "./transcript.js";
import { childRunOf, repointedChild, sameChildRun } from "./child-run.js";
import { settledRequests } from "../policy/request-status.js";

// A child's run is replaced whole when the owner re-points it on the card: an effort or an account chosen for one model
// means nothing on another, so nothing of the agent's own pick may leak into the owner's.
const asked: ChildAgentAsk = {
    move: "spawn",
    task: "Port the parser to zig",
    provider: "claude",
    model: "claude-opus-4-6",
    effort: "max",
    account: "work",
    on: "rog",
};

test("the provider's own loop and standard speed are the same run named or left out; an effort or another loop is not", () => {
    const run = { provider: "claude", model: "m" } as const;
    expect(sameChildRun(run, { ...run, harness: "native", fast: false })).toBe(true);
    expect(sameChildRun(run, { ...run, harness: "claude-code" })).toBe(false);
    expect(sameChildRun(run, { ...run, effort: "high" })).toBe(false);
});

test("re-pointing replaces the run whole and keeps what the agent asked for; keeping its pick changes nothing", () => {
    expect(repointedChild(asked, { provider: "codex", model: "gpt-5.5" })).toEqual({
        move: "spawn",
        task: "Port the parser to zig",
        on: "rog",
        provider: "codex",
        model: "gpt-5.5",
        proposed: { provider: "claude", model: "claude-opus-4-6", effort: "max", account: "work" },
    });
    expect(repointedChild(asked, childRunOf(asked))).toBe(asked);
});

test("a settled request shows what started: re-pointed by a yes, but not by a no or on a child already running", () => {
    const settle = (child: ChildAgentAsk, decision: "once" | "deny") => {
        const card: TranscriptPermission = { requestId: "r1", toolName: "agents.spawn", status: "pending", child };
        const answer = { kind: "permission", requestId: "r1", decision, child: { provider: "codex", model: "gpt-5.5" } } as const;
        return settledRequests({ permission: card }, answer).permission;
    };
    expect(settle(asked, "once")).toMatchObject({ status: "allowed", child: { model: "gpt-5.5", proposed: { model: "claude-opus-4-6" } } });
    expect(settle(asked, "deny")?.child).toEqual(asked);
    expect(settle({ ...asked, move: "send", child: "sub-1" }, "once")?.child?.model).toBe("claude-opus-4-6");
});
