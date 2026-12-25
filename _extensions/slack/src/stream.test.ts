import type { CardView, TurnProgress } from "@intentic/connector-runtime";
import { streamChunks, streamShown } from "./stream.js";

const view = (over: Partial<TurnProgress>, rest: Partial<CardView> = {}): CardView => ({
    progress: { startedAt: 0, openedAt: 0, opened: { conversationId: "conv-1" }, steps: [], stepCount: 0, writing: false, ended: false, ...over },
    now: 72_000,
    detail: "steps",
    ...rest,
});

test("each edit sends only what changed: a title, a new step, a step settling", () => {
    const shown = streamShown();
    const reading = { id: "s1", tool: "Read", kind: "read" as const, target: "src/a.ts" };
    const running = view({ steps: [{ ...reading, status: "running" }] });
    expect(streamChunks(running, shown)).toEqual([
        { type: "plan_update", title: "Working on it · 1m 12s" },
        { type: "task_update", id: "s1", title: "Reading src/a.ts", status: "in_progress" },
    ]);
    expect(streamChunks(running, shown)).toEqual([]);
    const plan = [
        { text: "Reproduce", status: "completed" as const },
        { text: "Fix the guard", status: "in_progress" as const },
        { text: "Test", status: "pending" as const },
    ];
    expect(streamChunks(view({ plan, steps: [{ ...reading, status: "failed" }] }), shown)).toEqual([
        { type: "plan_update", title: "Fix the guard (2/3) · 1m 12s" },
        { type: "task_update", id: "s1", title: "Read src/a.ts", status: "error" },
    ]);
});
