import { STATE_DIR } from "@intentic/constants";
import type { GitChanges } from "../../schemas/git/git.js";
import type { GitLog } from "../../schemas/git/git-history.js";
import { holdsWork, starterStateOf } from "./made-work.js";

// What counts as work for "No repository to push this work to". A phone that had just signed up was told its work had
// nowhere to go before it had sent a message: the workspace held only the daemon's state and the seeded starter site.

const FRESH = [STATE_DIR, "site"];
const NOTHING: GitChanges = { repos: [] };
const EDITED = { repos: [{ repo: "site", branch: "main", conflicted: [], staged: [], unstaged: [{ path: "index.astro", status: "modified", additions: 2, deletions: 1 }] }] } as GitChanges;
const log = (commits: number, hasMore = false) => ({ repo: "site", branch: "main", hasMore, commits: Array.from({ length: commits }, () => ({})) }) as GitLog;

test.each<[string, Parameters<typeof starterStateOf>[0], GitChanges | undefined, ReturnType<typeof starterStateOf>]>([
    ["its one seed commit, clean", { data: log(1), failed: false }, NOTHING, "seed"],
    ["history not read yet", { failed: false }, NOTHING, "unread"],
    ["changes not read yet", { data: log(1), failed: false }, undefined, "unread"],
    ["a commit past the seed", { data: log(1, true), failed: false }, NOTHING, "moved"],
    ["a change nobody committed", { data: log(1), failed: false }, EDITED, "moved"],
    // The seed always has exactly one commit: a `site` with no history, or none git can read, is not it.
    ["no commit at all", { data: log(0), failed: false }, NOTHING, "moved"],
    ["a history git cannot read", { failed: true }, undefined, "moved"],
])("a starter site with %s", (_name, history, changes, state) => {
    expect(starterStateOf(history, changes)).toBe(state);
});

test("work is a starter built on or anything else at the top, never the sandbox's own furniture", () => {
    expect([undefined, [STATE_DIR], [...FRESH, "refs"]].map((names) => holdsWork(names, "seed"))).toEqual([false, false, false]);
    expect([holdsWork(FRESH, "unread"), holdsWork(FRESH, "moved"), holdsWork([...FRESH, "notes.md"], "seed")]).toEqual([false, true, true]);
});
