import { elapsedOf, formatElapsed, STEPS_KEPT, stepPhrase, trackTurnProgress } from "./progress.js";

const frame = (over: object) => ({ automationId: "a", ...over });

test("a turn that waited before it opened counts its work from the moment it opened", () => {
    let now = 0;
    const tracker = trackTurnProgress(() => now);
    tracker.apply(frame({ queued: "Another task is running" }));
    now = 60_000;
    tracker.apply(frame({ opened: { conversationId: "c1" } }));
    now = 75_000;
    expect(elapsedOf(tracker.state(), now)).toBe(15_000);
});

test("reply text marks the agent as writing until its next step begins", () => {
    const tracker = trackTurnProgress();
    tracker.apply(frame({ delta: "Looking" }));
    expect(tracker.state().writing).toBe(true);
    tracker.apply(frame({ step: { id: "t1", tool: "Grep", kind: "search", target: "redirect", status: "running" } }));
    expect(tracker.state().writing).toBe(false);
});

test("a settled step keeps its status when a later frame for it arrives running, and only the newest steps are kept", () => {
    const tracker = trackTurnProgress();
    tracker.apply(frame({ step: { id: "s", tool: "Agent", kind: "delegate", status: "done" } }));
    tracker.apply(frame({ step: { id: "s", tool: "Agent", kind: "delegate", target: "review the diff", status: "running" } }));
    expect(tracker.state().steps[0]).toEqual({ id: "s", tool: "Agent", kind: "delegate", target: "review the diff", status: "done" });
    for (let index = 0; index < STEPS_KEPT + 5; index += 1) {
        tracker.apply(frame({ step: { id: `t${index}`, tool: "Read", kind: "read", status: "done" } }));
    }
    expect(tracker.state().steps).toHaveLength(STEPS_KEPT);
    expect(tracker.state().stepCount).toBe(STEPS_KEPT + 6);
});

test.each([
    ["execute", "cd /work/app && pnpm test login\necho done", "pnpm test login"],
    ["fetch", "https://docs.example.com/guide/start?x=1", "docs.example.com/guide/start"],
    ["fetch", "not a url", "not a url"],
    ["edit", `a/${"segment/".repeat(12)}file.ts`, `…/${"segment/".repeat(7)}file.ts`],
] as const)("a step's object is shortened for a glance: %s %j", (kind, target, object) => {
    expect(stepPhrase({ id: "1", tool: "x", kind, target, status: "done" }).object).toBe(object);
});

// A channel asked to see that the agent works, not what it touches: a command or a path never reaches it.
test("quiet drops what a step acted on, and a tool with no kind of its own is named in words", () => {
    expect(stepPhrase({ id: "1", tool: "Bash", kind: "execute", target: "cat .env", status: "running" }, true)).toEqual({ verb: "Running" });
    expect(stepPhrase({ id: "2", tool: "mcp__github__create_pull_request", kind: "other", status: "done" })).toEqual({ verb: "Used", object: "github: create pull request" });
});

test("elapsed time reads in seconds, minutes, then hours", () => {
    expect(formatElapsed(42_400)).toBe("42s");
    expect(formatElapsed(185_000)).toBe("3m 05s");
    expect(formatElapsed(3_720_000)).toBe("1h 02m");
});
