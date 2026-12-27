import { type StripPick, stripDrawn } from "./composerStrips";

// One strip stands against the box and the rest are icons; an armed edit is the reader's own press, so it outranks what
// waits on them.
it.each([
    [[], undefined],
    [[`queue`], `queue`],
    [[`status`, `dock`, `queue`], `dock`],
    [[`dock`, `edit`], `edit`],
] as const)(`draws of %o only %s`, (present, drawn) => {
    expect(stripDrawn(present)).toBe(drawn);
});

describe(`the strip the reader brought up`, () => {
    const queue: StripPick = { strip: `queue`, beside: [`dock`, `queue`], asked: [`a`] };
    it(`stands over a more pressing one that was already there`, () => {
        expect(stripDrawn([`dock`, `queue`, `status`], queue)).toBe(`queue`);
    });
    it(`gives way to a more pressing one that came since, and to a new ask in the dock`, () => {
        expect(stripDrawn([`dock`, `gate`, `queue`], queue)).toBe(`dock`);
        expect(stripDrawn([`dock`, `queue`], queue, true)).toBe(`dock`);
    });
    it(`leaves the place to the first of the rest once it is gone`, () => {
        expect(stripDrawn([`dock`, `status`], queue)).toBe(`dock`);
    });
});
