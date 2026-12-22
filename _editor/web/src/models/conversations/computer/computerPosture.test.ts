import { computerMode, markOf } from "./computerPosture";

// The pill of a chat on this computer reads the conversation's own mark, which a card, the board or another window may
// have moved, rather than this window's last pick.
describe(`the mode a chat on this computer is in`, () => {
    const idle = { live: undefined, streaming: false, card: undefined } as const;

    it(`is this window's pick until the conversation is on record`, () => {
        expect(computerMode({ ...idle, picked: `default` })).toBe(`default`);
        expect(computerMode({ ...idle, picked: `bypassPermissions` })).toBe(`bypassPermissions`);
    });

    it(`is the conversation's mark from then on, whichever way this window last picked`, () => {
        expect(computerMode({ ...idle, picked: `default`, card: { autoApprove: `own` } })).toBe(`bypassPermissions`);
        expect(computerMode({ ...idle, picked: `bypassPermissions`, card: {} })).toBe(`default`);
        expect(computerMode({ ...idle, picked: `plan`, card: { autoApprove: `own` } })).toBe(`plan`);
    });

    it(`is what a running turn says of itself, and no longer once that turn is over`, () => {
        expect(computerMode({ live: `plan`, streaming: true, picked: `default`, card: {} })).toBe(`plan`);
        expect(computerMode({ live: `bypassPermissions`, streaming: false, picked: `default`, card: {} })).toBe(`default`);
    });
});

it(`a pick moves the mark only where it changes it`, () => {
    expect(markOf(`bypassPermissions`, {})).toBe(true);
    expect(markOf(`default`, { autoApprove: `own` })).toBe(false);
    expect(markOf(`default`, {})).toBeUndefined();
    expect(markOf(`plan`, { autoApprove: `own` })).toBeUndefined();
    expect(markOf(`bypassPermissions`, undefined)).toBeUndefined();
});
