import type { GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import { matchesSearch, searchWords } from "./searchCommits.js";

const commit = (over: Partial<GitCommit> = {}): GitCommit => ({
    sha: `a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2`,
    short: `a1b2c3d`,
    parents: [],
    subject: `feat(graph): lane colours`,
    body: ``,
    author: `Renée Dupont`,
    email: `renee@example.com`,
    at: 0,
    refs: [],
    head: false,
    ...over,
});

const find = (term: string, target = commit()): boolean => matchesSearch(target, searchWords(term));

describe(`matchesSearch`, () => {
    it.each([
        [`   `, true],
        // Every word must match, but any field may be the one that matches it.
        [`LANE renee`, true],
        [`lane nonsense`, false],
        [`Renée`, true],
        [`feat graph`, true],
        [`feat(graph)`, true],
        [`a1b2c3d`, true],
        [`ffffff`, false],
        [`hotfix`, true],
        [`release`, true],
    ])(`%s: %p`, (term, found) => {
        expect(find(term, commit({ body: `cherry-picked from hotfix`, refs: [`origin/release-2`] }))).toBe(found);
    });

    // An agent's commit names intentic, so the person it was for is found by the name the sandbox read off its trailer.
    it(`finds an agent's commit by the person it was for`, () => {
        const agentWork = commit({
            author: `intentic`,
            email: `agent@intentic.dev`,
            requestedBy: { conversation: `c1`, name: `Ada Lovelace`, email: `ada@example.com` },
        });
        expect(find(`ada lovelace`, agentWork)).toBe(true);
        expect(find(`ada@example`, agentWork)).toBe(true);
        expect(find(`grace`, agentWork)).toBe(false);
    });

});
