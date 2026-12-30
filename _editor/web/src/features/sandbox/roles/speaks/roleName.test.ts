import { keepsName, type NameTrouble, nameTrouble } from "./roleName";

// A name is refused where it would be saved and never answer, and only warned about where it would answer too often.
const named = (...names: readonly string[]) => names.map((wakeWord) => ({ id: wakeWord.toLowerCase(), wakeWord }));

test.each<[string, string, NameTrouble | undefined, boolean]>([
    [`no name`, ` `, undefined, true],
    [`a plain one`, `Viktor`, undefined, true],
    [`its own, unchanged`, `Teni`, undefined, true],
    [`one nobody can say`, `42!`, { kind: `invalid` }, false],
    [`one that sounds like another role's`, `Maks`, { kind: `alike`, name: `Max` }, false],
    [`a short one`, `Bob`, { kind: `short` }, true],
])(`%s`, (_name, word, trouble, kept) => {
    const roles = named(`Teni`, `Max`);
    expect([nameTrouble(word, `teni`, roles), keepsName(word, `teni`, roles)]).toEqual([trouble, kept]);
});

test(`a fifth name waits until another role gives one up, and a role that has one may change it`, () => {
    const roles = named(`Teni`, `Max`, `Kira`, `Oskar`);
    expect(nameTrouble(`Bruno`, `new`, roles)).toEqual({ kind: `full`, most: 4 });
    expect(nameTrouble(`Bruno`, `oskar`, roles)).toBeUndefined();
});
