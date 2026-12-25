import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { MAX_REPO_CHANGES as MAX } from "./changes/changes.js";
import { capRepoChanges } from "./git.routes.js";

const changes = (count: number): GitChange[] => Array.from({ length: count }, (_, index) => ({ path: `${index}.ts`, status: "modified" }));

// Conflicts are never cut, staged fills before unstaged, and each side says its own remainder.
test.each<{ sent: number[]; shipped: number[]; truncated: { staged: number; unstaged: number } }>([
    { sent: [3, 10, 20], shipped: [3, 10, 20], truncated: { staged: 0, unstaged: 0 } },
    { sent: [0, MAX - 100, 5000], shipped: [0, MAX - 100, 100], truncated: { staged: 0, unstaged: 4900 } },
    { sent: [0, MAX + 1, 5], shipped: [0, MAX, 0], truncated: { staged: 1, unstaged: 5 } },
    { sent: [MAX + 50, 10, 10], shipped: [MAX + 50, 0, 0], truncated: { staged: 10, unstaged: 10 } },
])("a repo's rows are cut to the budget: %j", ({ sent: [conflicted = 0, staged = 0, unstaged = 0], shipped, truncated }) => {
    const capped = capRepoChanges(changes(conflicted), changes(staged), changes(unstaged));
    expect([capped.conflicted.length, capped.staged.length, capped.unstaged.length]).toEqual(shipped);
    expect(capped.truncated).toEqual(truncated);
});
