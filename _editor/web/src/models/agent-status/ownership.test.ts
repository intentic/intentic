import { boardOwners, mayAssign, ownedBy, ownerLook, sessionMark } from "./ownership";

const owner = { email: `Ania@Example.com`, since: 1 };
const bob = { email: `bob@example.com`, name: `Bob Stone`, since: 2 };

it(`names an owner by the recorded name, then presence, then the address, however the address is cased`, () => {
    const roster = [{ email: `ania@example.com`, name: `Ania K.` }];
    expect(ownerLook({ ...owner, name: `Ania Nowak` }, bob.email, roster)).toMatchObject({ name: `Ania Nowak`, short: `Ania`, mine: false });
    expect(ownerLook(owner, undefined, roster)).toMatchObject({ name: `Ania K.`, mine: false });
    expect(ownerLook(owner, `ania@example.com`, [])).toMatchObject({ name: `Ania@Example.com`, short: `Ania`, mine: true });
    expect(ownerLook({ email: `ania@EXAMPLE.com` }, undefined, []).hue).toBe(ownerLook(owner, undefined, []).hue);
});

it(`marks a card with somebody else's name or the program that started an unowned one, never the reader's own`, () => {
    const me = `ania@example.com`;
    const program = { startedBy: `token:nightly CI` };
    expect(sessionMark({ owner }, bob.email, [])).toMatchObject({ kind: `person`, look: { short: `Ania` } });
    expect(sessionMark(program, me, [])).toEqual({ kind: `token`, label: `nightly CI` });
    for (const card of [{ owner }, { owner, ...program }, { startedBy: bob.email }, { startedBy: `agent:fair-sage-ey2r` }, {}]) {
        expect(sessionMark(card, me, [])).toBeUndefined();
    }
});

it(`offers one chip per other owner, and keeps the one the filter names after their last card left`, () => {
    const names = (...asked: Parameters<typeof boardOwners>) => boardOwners(...asked).map((look) => look.short);
    const board = [{ owner: bob }, { owner }, { owner: { ...bob, email: `BOB@example.com` } }, {}];
    expect(names(board, `carol@example.com`, [])).toEqual([`Ania`, `Bob`]);
    expect(names(board, `ania@example.com`, [])).toEqual([`Bob`]);
    expect(names([], `ania@example.com`, [bob], bob.email)).toEqual([`Bob`]);
    expect(names([], `ania@example.com`, [], `ANIA@example.com`)).toEqual([]);
});

it(`matches the reader's address folded, and offers to assign what the daemon would allow`, () => {
    expect([ownedBy({ owner }, `ania@example.com`), ownedBy({ owner }, bob.email), ownedBy({ owner }, undefined), ownedBy({}, bob.email)]).toEqual([true, false, false, false]);
    expect([mayAssign(undefined, bob.email, false), mayAssign(owner, `ania@example.com`, false), mayAssign(owner, bob.email, true), mayAssign(owner, bob.email, false)]).toEqual([true, true, true, false]);
});
