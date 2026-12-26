import type { RepoChanges, WorkingChange } from "@intentic/sandbox-contract/schemas/git/git";
import { warmRows, WARM_LIMIT } from "./warmRows";

/* Read-ahead follows the workspace review's stable source order. */

const change = (path: string): WorkingChange => ({ path, status: `modified`, additions: 1, deletions: 0, revision: `rev-${path}` });

const repo = (name: string, sides: Partial<Pick<RepoChanges, "conflicted" | "staged" | "unstaged" | "error">> = {}): RepoChanges => ({
    repo: name,
    conflicted: [],
    staged: [],
    unstaged: [],
    ...sides,
});

describe(`warmRows`, () => {
    it(`reads ahead in the order the panel draws: conflicts, staged, unstaged, repo by repo`, () => {
        const rows = warmRows([
            repo(`root`, { staged: [change(`a.ts`)], unstaged: [change(`b.ts`)], conflicted: [change(`c.ts`)] }),
            repo(`intentic`, { unstaged: [change(`d.ts`)] }),
        ]);
        expect(rows).toEqual([
            { repo: `root`, path: `c.ts`, side: `conflicted`, revision: `rev-c.ts` },
            { repo: `root`, path: `a.ts`, side: `staged`, revision: `rev-a.ts` },
            { repo: `root`, path: `b.ts`, side: `unstaged`, revision: `rev-b.ts` },
            { repo: `intentic`, path: `d.ts`, side: `unstaged`, revision: `rev-d.ts` },
        ]);
    });

    it(`skips a repo git could not scan, and stops at the limit`, () => {
        const many = Array.from({ length: 10 }, (_, index) => change(`file-${index}.ts`));
        const rows = warmRows([repo(`torn`, { error: `not a git repository` }), repo(`root`, { unstaged: many })], 5);
        expect(rows).toHaveLength(5);
        expect(rows.every((row) => row.repo === `root`)).toBe(true);
    });

    it(`bounds a mass rename rather than spending minutes of daemon time on it`, () => {
        const huge = Array.from({ length: WARM_LIMIT + 40 }, (_, index) => change(`file-${index}.ts`));
        expect(warmRows([repo(`root`, { unstaged: huge })])).toHaveLength(WARM_LIMIT);
    });
});
