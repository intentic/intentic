import { idFromName } from "../idFromName";

// Nobody types an id: the name is folded into one the contract takes, and a clash gets the first free number.
it.each([
    [`  Ops / On-call!  `, [], `ops-on-call`],
    // Marks go, the letters stay.
    [`Księgowość`, [], `ksiegowosc`],
    [`Łódź Straße`, [], `lodz-strasse`],
    // Nothing in the name can spell an id.
    [`営業`, [], `profile`],
    [`!!!`, [`profile`], `profile-2`],
    [`Interns`, [`interns`, `interns-2`], `interns-3`],
    // The contract's 60 characters, with room for the number.
    [`a`.repeat(80), [`a`.repeat(56)], `${`a`.repeat(56)}-2`],
])(`folds %j beside %j into %s`, (name, taken, id) => {
    expect(idFromName(name, taken, `profile`)).toBe(id);
});
