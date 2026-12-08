import { sandboxQueue } from "./queue.js";

// The table the daemon hands every command an agent runs (INTENTIC_HEAVY), with an executable that stands in for queue-run.
const SPEC = { queue: true, queueRun: "/bin/sh", rules: { waitSeconds: 600, memoryGateSeconds: 90, maxHoldSeconds: 1200, rules: [] } };
const say = (): void => undefined;
const handed = (spec: object, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ INTENTIC_HEAVY: JSON.stringify(spec), ...extra });

test("under the daemon's table a run starts behind queue-run, in a lane of its own, with the table's waits", () => {
    expect(sandboxQueue(say, handed(SPEC))).toEqual({
        command: "/bin/sh",
        args: ["--pool", "lsp-diag", "--limit", "2", "--wait", "600", "--memory-gate", "90", "--max-hold", "1200", "--on-deadline", "run", "--label", "lsp-diag", "--"],
        say,
    });
});

test("a setting the table leaves out is the shipped one", () => {
    expect(sandboxQueue(say, handed({ queue: true, queueRun: "/bin/sh" }))?.args).toEqual([
        "--pool", "lsp-diag", "--limit", "2", "--wait", "900", "--memory-gate", "120", "--max-hold", "1800", "--on-deadline", "run", "--label", "lsp-diag", "--",
    ]);
});

test("the run starts at once off the sandbox, with the queue off, without queue-run, and inside a slot already held", () => {
    expect(sandboxQueue(say, {})).toBeUndefined();
    expect(sandboxQueue(say, { INTENTIC_HEAVY: "not json" })).toBeUndefined();
    expect(sandboxQueue(say, handed({ ...SPEC, queue: false }))).toBeUndefined();
    expect(sandboxQueue(say, handed({ ...SPEC, queueRun: "/nonexistent/queue-run" }))).toBeUndefined();
    expect(sandboxQueue(say, handed(SPEC, { INTENTIC_QUEUE_SLOT: "/tmp/intentic-queue/heavy/slot.1" }))).toBeUndefined();
    expect(sandboxQueue(say, handed(SPEC, { INTENTIC_HEAVY_HELD: "typechecker" }))).toBeUndefined();
});
