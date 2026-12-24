import { appendFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { atMostEvery, watchSessionRecords } from "./session-records-watch.js";
const temp = (): Promise<string> => mkdtemp(join(tmpdir(), "session-records-"));

// Writes to `file` until the watch has heard one: it is armed a beat after it is made (it lists the folders first), and
// a folder made after it is watched once its parent's event is heard.
const heardWriting = async (file: string, heard: () => number): Promise<void> => {
    const before = heard();
    await waitFor(async () => {
        await appendFile(file, "{}\n");
        expect(heard()).toBeGreaterThan(before);
    }, SETTLES);
};

test("a record written in any project's folder is heard, the projects folder and a project in it made only after the watch began", async () => {
    const projects = join(await temp(), ".claude", "projects");
    let heard = 0;
    const stop = watchSessionRecords(projects, () => (heard += 1));
    try {
        await mkdir(join(projects, "-work"), { recursive: true });
        await heardWriting(join(projects, "-work", "a.jsonl"), () => heard);
        await mkdir(join(projects, "-history-worktrees-x"));
        await heardWriting(join(projects, "-history-worktrees-x", "b.jsonl"), () => heard);
        expect(heard).toBeGreaterThan(1);
    } finally {
        stop();
    }
});

test("a pass owed runs at once past the floor, else once the floor has passed, a burst being one, and nothing is armed unowed", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_700_000_000_000);
    try {
        let runs = 0;
        const owed = atMostEvery(10 * 60_000, () => (runs += 1));
        await advanceTimersByTimeAsync(30 * 60_000);
        expect([runs, jest.getTimerCount()]).toEqual([0, 0]);
        owed.due();
        expect(runs).toBe(1);
        owed.due();
        owed.due();
        await advanceTimersByTimeAsync(9 * 60_000);
        expect(runs).toBe(1);
        await advanceTimersByTimeAsync(60_000);
        expect([runs, jest.getTimerCount()]).toEqual([2, 0]);
        owed.stop();
    } finally {
        jest.useRealTimers();
    }
});
