import { createJobQueue, type JobEnding, type JobSteps } from "./job-queue.js";

// Installs and removals one at a time, each driven step by step from the test.

const gate = () => {
    let open = (): void => undefined;
    const closed = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { closed, open };
};

const setUp = () => {
    const clock = { at: 0 };
    const queue = createJobQueue<string>({ keepMs: () => 100, now: () => clock.at });
    const said: string[] = [];
    // A job that runs until its gate opens or its signal stops it, holding when told to.
    const add = (id: string, { held = false, undo }: { readonly held?: boolean; readonly undo?: () => Promise<void> } = {}) => {
        const done = gate();
        const work: { steps?: JobSteps; release?: () => void } = {};
        queue.add({
            id,
            job: id,
            run: async (steps) => {
                said.push(`${id} runs`);
                work.steps = steps;
                if (held) {
                    work.release = steps.hold();
                }
                await Promise.race([done.closed, new Promise((resolve) => steps.signal.addEventListener("abort", resolve))]);
                steps.signal.throwIfAborted();
                work.release?.();
            },
            undo,
            ended: (ending: JobEnding) => void said.push(`${id} ${ending.how}${ending.how === "cancelled" && ending.undoFailed !== undefined ? `, ${ending.undoFailed}` : ""}`),
        });
        return { ...done, work };
    };
    return { queue, add, said, clock };
};

test("jobs run one at a time, and one cancelled while it waits never runs", async () => {
    const { queue, add, said } = setUp();
    const first = add("first");
    add("second");
    const third = add("third");
    expect(queue.cancel("second")).toBe("dropped");
    expect(queue.cancel("second")).toBe("over");
    first.open();
    third.open();
    await queue.idle();
    expect(said).toEqual(["second cancelled", "first runs", "first done", "third runs", "third done"]);
});

test("a cancel stops what runs, undoes it, and says when that failed", async () => {
    const { queue, add, said } = setUp();
    add("app", { undo: async () => void said.push("app undone") });
    add("stuck", {
        undo: async () => {
            throw new Error("it is open");
        },
    });
    await Bun.sleep(0);
    expect(queue.cancel("app")).toBe("stopping");
    await Bun.sleep(0);
    expect(queue.cancel("stuck")).toBe("stopping");
    await queue.idle();
    expect(said).toEqual(["app runs", "app undone", "app cancelled", "stuck runs", "stuck cancelled, it is open"]);
});

test("a cancel waits out a stretch that holds, then undoes it", async () => {
    const { queue, add, said } = setUp();
    const app = add("app", { held: true, undo: async () => void said.push("app undone") });
    await Bun.sleep(0);
    expect(queue.cancel("app")).toBe("waiting");
    expect(app.work.steps?.signal.aborted).toBe(false);
    app.open();
    await queue.idle();
    expect(app.work.steps?.signal.aborted).toBe(true);
    expect(said).toEqual(["app runs", "app undone", "app cancelled"]);
});

test("a job that holds with nothing to undo it finishes, its cancel refused", async () => {
    const { queue, add, said } = setUp();
    const removal = add("removal", { held: true });
    await Bun.sleep(0);
    expect(queue.cancel("removal")).toBe("refused");
    removal.open();
    await queue.idle();
    expect(said).toEqual(["removal runs", "removal done"]);
});

test("a job that fails does not stop the next, and an ended one is listed for as long as it is kept", async () => {
    const { queue, add, said, clock } = setUp();
    queue.add({
        id: "bad",
        job: "bad",
        run: async () => {
            throw new Error("no");
        },
        ended: (ending) => void said.push(`bad ${ending.how}`),
    });
    add("good").open();
    await queue.idle();
    expect(said).toEqual(["bad failed", "good runs", "good done"]);
    expect(queue.list()).toEqual(["bad", "good"]);
    clock.at = 101;
    expect(queue.list()).toEqual([]);
    expect(queue.get("bad")).toBeUndefined();
});

test("a job whose ending throws does not keep the next from running", async () => {
    const { queue, add, said } = setUp();
    queue.add({
        id: "bad",
        job: "bad",
        run: async () => undefined,
        ended: () => {
            throw new Error("nobody listens");
        },
    });
    add("good").open();
    await queue.idle();
    expect(said).toEqual(["good runs", "good done"]);
});
