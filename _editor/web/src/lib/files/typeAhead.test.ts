import { createTypeAhead, typeAheadTarget } from "./typeAhead";

it.each<[string | null, string, string | undefined]>([
    [null, `s`, `scripts`],
    // A lone letter steps past the entry it is on, and round to the top.
    [`scripts`, `s`, `src`],
    [`src`, `ss`, `setup.ts`],
    [`setup.ts`, `sss`, `scripts`],
    // A longer prefix stays on the entry it already matches.
    [`src`, `sr`, `src`],
    [`scripts`, `se`, `setup.ts`],
    [null, `rea`, `README.md`],
    [`src`, `zz`, undefined],
])(`from %s, typing %s lands on %s`, (lead, word, landed) => {
    expect(typeAheadTarget([`assets`, `scripts`, `src`, `README.md`, `setup.ts`], (name) => name, lead, word)).toBe(landed);
});

it(`builds a word from presses close together, a space only inside one, and starts again after a pause`, () => {
    const typing = createTypeAhead();
    const press = (key: string, now: number, ctrlKey = false) => typing.typed({ key, ctrlKey, metaKey: false, altKey: false }, now);
    expect([press(` `, 0), press(`ArrowDown`, 0), press(`a`, 0, true), press(`a`, 0)]).toEqual([undefined, undefined, undefined, `a`]);
    expect([typing.add(`S`, 0), typing.add(`r`, 100)]).toEqual([`s`, `sr`]);
    expect([press(` `, 900), press(` `, 901)]).toEqual([` `, undefined]);
    expect(typing.add(`a`, 901)).toBe(`a`);
});
