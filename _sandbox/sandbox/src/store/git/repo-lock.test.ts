import { createRepoLock, type RepoLock, type RepoLockMode } from "./repo-lock.js";

// The one lock every write to a repository goes through: a pair let in together that should not be is two git processes
// on one index, or a land writing a tree the derived writers are reading.

const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
};

// A task held open until told to end, and the order tasks began in.
const holding = (lock: RepoLock, began: string[]) => (name: string, mode: RepoLockMode, repo = "app") => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = lock.run(repo, mode, async () => {
        began.push(name);
        await promise;
    });
    return { end: async () => { resolve(); await done; await settle(); } };
};

test("exclusive tasks run one at a time in the order they came, each repo on its own", async () => {
    const lock = createRepoLock();
    const began: string[] = [];
    const hold = holding(lock, began);
    const first = hold("first", "exclusive");
    const second = hold("second", "exclusive");
    const elsewhere = hold("elsewhere", "exclusive", "site");
    await settle();
    expect(began).toEqual(["first", "elsewhere"]);
    expect([lock.depth("app"), lock.depth("site"), lock.depth("none")]).toEqual([2, 1, 0]);
    await first.end();
    expect(began).toEqual(["first", "elsewhere", "second"]);
    await second.end();
    await elsewhere.end();
    expect([lock.depth("app"), lock.depth("site")]).toEqual([0, 0]);
});

test("staging runs beside the derived writers, past a land waiting for them, and never beside another staging or that land", async () => {
    const lock = createRepoLock();
    const began: string[] = [];
    const hold = holding(lock, began);
    const writers = hold("writers", "derive");
    const land = hold("land", "exclusive");
    const chip = hold("chip", "index");
    const next = hold("next chip", "index");
    await settle();
    expect(began).toEqual(["writers", "chip"]);
    await chip.end();
    expect(began).toEqual(["writers", "chip", "next chip"]);
    // The writers are gone and a staging is still going: the land waits for that one, and nothing passes it now.
    const late = hold("late chip", "index");
    await writers.end();
    expect(began).toEqual(["writers", "chip", "next chip"]);
    await next.end();
    expect(began.at(-1)).toBe("land");
    await land.end();
    expect(began.at(-1)).toBe("late chip");
    await late.end();
});

test("the writers start beside a staging already going, and wait for anything else", async () => {
    const lock = createRepoLock();
    const began: string[] = [];
    const hold = holding(lock, began);
    const chip = hold("chip", "index");
    const writers = hold("writers", "derive");
    const again = hold("writers again", "derive");
    await settle();
    expect(began).toEqual(["chip", "writers"]);
    await chip.end();
    expect(began).toEqual(["chip", "writers"]);
    await writers.end();
    expect(began).toEqual(["chip", "writers", "writers again"]);
    await again.end();
});

test("a task that throws hands its error to its caller and the lock to the next", async () => {
    const lock = createRepoLock();
    const failed = lock.run("app", "exclusive", async () => {
        throw new Error("no");
    });
    const after = lock.run("app", "exclusive", async () => "ran");
    await expect(failed).rejects.toThrow("no");
    expect(await after).toBe("ran");
});
