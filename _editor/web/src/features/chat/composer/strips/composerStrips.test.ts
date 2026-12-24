import { stripsDrawn } from "./composerStrips";

// The most pressing strip stands alone against the box and the rest wait behind "N more"; an armed edit is the reader's
// own press, so it outranks what waits on them.
it.each([
    [[], false, [], 0],
    [[`queue`], false, [`queue`], 0],
    [[`status`, `dock`, `queue`], false, [`dock`], 2],
    [[`dock`, `edit`], false, [`edit`], 1],
    [[`status`, `dock`, `queue`], true, [`dock`, `queue`, `status`], 0],
] as const)(`draws of %o (opened: %s) only %o, folding %i`, (present, open, drawn, folded) => {
    expect(stripsDrawn(present, open)).toEqual({ drawn: new Set(drawn), folded });
});
