import type { WorkspaceTree } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { coalescingWorkspaceTree } from "./workspace-tree-coalesce.js";

// A walk the test settles by hand, each answer a tree named after its root and which walk it was.
const heldWalks = () => {
    const walked: string[] = [];
    const settles: (() => void)[] = [];
    const walk = (root: string): Promise<WorkspaceTree> => {
        const nth = walked.push(root);
        return new Promise((resolve) => settles.push(() => resolve({ root: `${root}#${nth}`, tree: [], hidden: 0, barren: [] })));
    };
    return { walked, settles, walk };
};

afterEach(() => jest.useRealTimers());

test("callers of one root share the walk under way and its answer for the window after it, and no longer", async () => {
    jest.useFakeTimers();
    const { walked, settles, walk } = heldWalks();
    const tree = coalescingWorkspaceTree(walk, 500);
    const callers = [tree("/a"), tree("/a")];
    void tree("/b");
    expect(walked).toEqual(["/a", "/b"]);
    // However long it takes: a walk still running is joined past the window too.
    jest.setSystemTime(Date.now() + 5_000);
    callers.push(tree("/a"));
    settles[0]!();
    expect((await Promise.all(callers)).map(({ root }) => root)).toEqual(["/a#1", "/a#1", "/a#1"]);

    jest.setSystemTime(Date.now() + 499);
    expect((await tree("/a")).root).toBe("/a#1");
    // The window is an expiry, not a lease to renew: reuse must not push it forward.
    jest.setSystemTime(Date.now() + 1);
    void tree("/a");
    expect(walked).toEqual(["/a", "/b", "/a"]);
});

test("a failed walk is not cached, so the next caller retries", async () => {
    const { walk, settles } = heldWalks();
    let failed = false;
    const tree = coalescingWorkspaceTree((root) => {
        if (failed) {
            return walk(root);
        }
        failed = true;
        return Promise.reject(new Error("walk blew up"));
    });
    await expect(tree("/a")).rejects.toThrow("walk blew up");
    const retried = tree("/a");
    settles[0]!();
    expect((await retried).root).toBe("/a#1");
});
