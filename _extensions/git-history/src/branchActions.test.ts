import { opensFrom, shortBranchName } from "./branchActions.js";

// A view or a start takes a branch's short name: the remote's half of a ref is folded away here, or the daemon is asked
// for a branch called `origin/feature/x` that no repository has.

it.each([
    [`origin/feature/x`, [`origin`], `feature/x`],
    [`feature/x`, [`origin`], `feature/x`],
    [`originals/x`, [`origin`], `originals/x`],
    // A remote's own name may carry a slash.
    [`team/fork/fix`, [`team`, `team/fork`], `fix`],
])(`the short name of %s with remotes %j`, (ref, remotes, short) => {
    expect(shortBranchName(ref, remotes)).toBe(short);
});

// The daemon makes the local branch from origin's tip; a branch only another remote holds has none to make.
describe(`opensFrom`, () => {
    it(`opens a local branch, or one origin holds, and nothing only another remote has`, () => {
        expect(opensFrom(true, [])).toBe(true);
        expect(opensFrom(false, [`origin`, `fork`])).toBe(true);
        expect(opensFrom(false, [`upstream`])).toBe(false);
    });
});
