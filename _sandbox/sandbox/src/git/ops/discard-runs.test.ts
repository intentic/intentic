import { createDiscardRuns } from "./discard-runs.js";

test("a second press on the same target joins the discard running, and the repo reads as discarding until every one ends", async () => {
    const runs = createDiscardRuns();
    let started = 0;
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const task = async (): Promise<void> => {
        started += 1;
        await held;
    };
    const first = runs.run("root", `["old-web/"]`, task);
    expect(runs.run("root", `["old-web/"]`, task)).toBe(first);
    expect(started).toBe(1);
    await runs.run("root", `["notes.md"]`, async () => undefined);
    expect(runs.repos()).toEqual(["root"]);
    release();
    await first;
    expect(runs.repos()).toEqual([]);
});

test("a discard that fails still stops reading as running, and the next press starts afresh", async () => {
    const runs = createDiscardRuns();
    const task = jest.fn(() => Promise.reject(new Error("git refused")));
    for (const presses of [1, 2]) {
        await expect(runs.run("app", "[]", task)).rejects.toThrow("git refused");
        expect(task).toHaveBeenCalledTimes(presses);
        expect(runs.repos()).toEqual([]);
    }
});
