import type { GitChanges, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { spliceRepoChanges } from "./spliceRepoChanges";

// A commit's one-repo answer stands in for a full rescan: it replaces only its own repo, drops it on the daemon's say-so,
// and leaves every other repo's rows and attribution untouched.
const repo = (name: string, path?: string): RepoChanges => ({
    repo: name,
    conflicted: [],
    staged: [],
    unstaged: path === undefined ? [] : [{ path, status: `modified` }],
});
const held: GitChanges = { repos: [repo(`root`), repo(`intentic`, `a.ts`), repo(`logs`)], originAgents: { a1: { title: `Older land`, provider: `claude` } } };

it(`replaces the committed repo in place and merges its agents over the held ones`, () => {
    const after = spliceRepoChanges(held, `intentic`, { committed: true, changes: repo(`intentic`, `notes.md`), originAgents: { a2: { title: `Write notes`, provider: `codex` } } });
    expect(after.repos).toEqual([repo(`root`), repo(`intentic`, `notes.md`), repo(`logs`)]);
    expect(Object.keys(after.originAgents ?? {})).toEqual([`a1`, `a2`]);
});

it(`drops the repo when the commit reports nothing left, and appends one the cache was not holding`, () => {
    expect(spliceRepoChanges(held, `intentic`, { committed: true }).repos).toEqual([repo(`root`), repo(`logs`)]);
    expect(spliceRepoChanges({ repos: [repo(`root`)] }, `web`, { committed: true, changes: repo(`web`, `b.ts`) }).repos).toEqual([repo(`root`), repo(`web`, `b.ts`)]);
});
