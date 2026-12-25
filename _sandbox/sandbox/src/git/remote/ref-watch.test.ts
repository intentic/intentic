import { BATCH_MS, conversationOfRef, createRepoBatcher } from "./ref-watch.js";

// The batching rule on fake timers; ref-watch.integration.test.ts covers what git's own writes read as.

const batches: [repos: string[], conversations?: readonly string[] | undefined][] = [];
beforeEach(() => {
    jest.useFakeTimers();
    batches.length = 0;
});
afterEach(() => jest.useRealTimers());

test("a burst is one sorted batch a window after its first move, and the next move opens a fresh one", () => {
    const { add } = createRepoBatcher((...batch) => batches.push(batch));
    add({ repo: "root" }, { repo: "other" });
    jest.advanceTimersByTime(BATCH_MS - 1);
    // One commit writes the ref and the reflog, so a repeat is the common case; it does not reset the window.
    add({ repo: "root" });
    expect(batches).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(batches).toEqual([[["other", "root"], undefined]]);
    add({ repo: "other" });
    jest.advanceTimersByTime(BATCH_MS);
    expect(batches).toHaveLength(2);
});

// Every agent's commit writes its own branch in the shared git dir. Said as only its own, a move leaves every other
// conversation's review alone; said as just "root moved", one commit re-read every review on every board.
test("a window of only conversations' own refs names them, and anything else in it names none", () => {
    const { add } = createRepoBatcher((...batch) => batches.push(batch));
    add({ repo: "root", conversation: "c1" }, { repo: "web", conversation: "c2" }, { repo: "root", conversation: "c1" });
    jest.advanceTimersByTime(BATCH_MS);
    add({ repo: "root", conversation: "c1" }, { repo: "root" });
    jest.advanceTimersByTime(BATCH_MS);
    expect(batches).toEqual([
        [["root", "web"], ["c1", "c2"]],
        [["root"], undefined],
    ]);
});

test.each([
    "refs/heads/agent/c1",
    "refs/heads/agent/c1.lock",
    "refs/agent/c1",
    "refs/remotes/origin/agent/c1",
    "refs/intentic/carried/c1",
    "refs/intentic/dropped/c1",
    "refs/runner-incoming/c1",
    "refs/runner-delivered/c1",
])("%s is the conversation's own", (ref) => {
    expect(conversationOfRef(ref)).toBe("c1");
});

// The main line, a named branch, the directory that holds agents' branches, and a ref nested under an agent's name: each
// may move what every review measures against.
test.each(["HEAD", "logs/HEAD", "packed-refs.lock", "rebase-merge/done", "refs/heads/main", "refs/heads/agent", "refs/heads/agent/c1/sub", "refs/tags/v1", "refs/remotes/origin/main"])(
    "%s is nobody's own",
    (ref) => {
        expect(conversationOfRef(ref)).toBeUndefined();
    },
);
