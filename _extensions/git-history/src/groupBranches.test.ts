import type { GitBranch, GitRemoteBranch } from "@intentic/sandbox-contract/schemas/git/git";
import { groupBranches } from "./groupBranches.js";

const local = (name: string, over: Partial<GitBranch> = {}): GitBranch => ({
    name,
    current: false,
    ahead: 0,
    behind: 0,
    at: 1000,
    ...over,
});

const remote = (name: string, at = 1000): GitRemoteBranch => {
    const slash = name.indexOf(`/`);
    return { name, remote: name.slice(0, slash), branch: name.slice(slash + 1), at };
};

describe(`groupBranches`, () => {
    // Paired by name, not by the configured upstream; a branch's name may carry slashes, a remote's half ends at the first.
    it(`makes one row of a local branch and the remotes' branches of its name, and keeps one only a side of it has`, () => {
        const groups = groupBranches(
            [local(`main`, { at: 9, upstream: `origin/main`, gone: true }), local(`scratch`, { at: 5 })],
            [remote(`origin/main`), remote(`upstream/main`), remote(`origin/release/2024/q1`, 3)],
        );
        expect(groups.map((group) => [group.name, group.local?.name, group.remotes.map((entry) => entry.remote)])).toEqual([
            [`main`, `main`, [`origin`, `upstream`]],
            [`scratch`, `scratch`, []],
            [`release/2024/q1`, undefined, [`origin`]],
        ]);
    });
    /* A branch that exists only on a remote is the row "somebody pushed something you do not have": the one a view or an agent's start makes the local one for. */
    /* PAIRED BY NAME, NOT BY THE CONFIGURED UPSTREAM. */
    // A branch name may contain slashes; a remote name may not, so the split is on the FIRST slash only.
    it(`puts the current branch first, then the newest tip`, () => {
        const groups = groupBranches([local(`old`, { at: 1 }), local(`new`, { at: 9 }), local(`checked-out`, { at: 5, current: true })], []);
        expect(groups.map((group) => group.name)).toEqual([`checked-out`, `new`, `old`]);
    });

    // The group's time is the newest tip in it, so a branch someone else pushed to sorts by that push rather
    // than by the older local copy.
    it(`orders a group by its newest tip, local or remote`, () => {
        const groups = groupBranches([local(`a`, { at: 1 }), local(`b`, { at: 5 })], [remote(`origin/a`, 9)]);
        expect(groups.map((group) => group.name)).toEqual([`a`, `b`]);
    });
});
