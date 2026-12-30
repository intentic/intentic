// The composer's one rule: a control set to something else is named on the settings button and leads its menu, and one at its
// default waits under it. In both places it is two entry points to one choice; in neither, a feature that quietly stopped
// offering itself.
import { type ComposerControl, type ComposerControlSituation, CONTROL_ORDER, NAMED_ORDER, overflowRows, ridesRow } from "./composerMore";

// An ordinary isolated chat that has run a turn: nothing set, everything offered but what only a draft has.
const PLAIN: ComposerControlSituation = {
    placementOffered: true,
    placed: false,
    role: undefined,
    runThrough: `idle`,
    voiceAgent: false,
    roleOffered: true,
    voiceOffered: true,
    landOffered: true,
    lands: false,
    landOwn: false,
};
const DRAFT = { startOffered: true, sealOffered: true } as const;
const SET = {
    placed: true,
    startSet: true,
    sealOwn: true,
    role: `ada`,
    runThrough: `running`,
    voiceAgent: true,
    landOwn: true,
} as const satisfies Partial<ComposerControlSituation>;
const ALL = `placement startFrom seal role runThrough voice land`;
const CHAT = `placement role runThrough voice land`;

it.each<[string, Partial<ComposerControlSituation>, string, string]>([
    [`an untouched chat`, {}, ``, CHAT],
    [`an untouched draft`, DRAFT, ``, ALL],
    [`a draft with everything set`, { ...DRAFT, ...SET }, ALL, ``],
    // What a chat was given before its first turn is the card's to say once it ran.
    [`a chat with everything set`, SET, CHAT, ``],
    [`one thing set`, { role: `ada` }, `role`, `placement runThrough voice land`],
    // Following the sandbox or the house, whichever way that reads, is the default.
    [`a chat following a sandbox that lands and a house that starts private`, { ...DRAFT, lands: true, sealPrivate: true }, ``, ALL],
    // A role, placement or landing answer set before the chat stopped being offered it is not said: the send drops it.
    [
        `a chat offered little`,
        { ...SET, placementOffered: false, roleOffered: false, voiceOffered: false, landOffered: false },
        `runThrough`,
        ``,
    ],
    // (2026-12-29) Runners paired, and a hands-off menu with no word of them.
    [`plain words`, { plain: true }, ``, `placement land`],
    [`plain words with nowhere else to run`, { plain: true, placementOffered: false }, ``, `land`],
    [`plain words, kept separate`, { plain: true, landOwn: true }, `land`, `placement`],
    // (2026-12-25) "Start on <computer>" pressed in a hands-off sandbox left a composer that looked untouched.
    [`plain words, placed on another computer`, { plain: true, placed: true }, `placement`, `land`],
    [`plain words with everything set`, { ...DRAFT, ...SET, plain: true }, ALL, ``],
    [`a plain-words draft`, { ...DRAFT, plain: true }, ``, `placement seal land`],
    [`a guest`, { ...DRAFT, ...SET, guest: true }, ``, ``],
    // An agent on this computer has no sandbox to place it in, start it from, land its work or give it a role.
    [`an agent on this computer`, { ...DRAFT, computer: true }, ``, ``],
])(`places every control once: %s`, (_name, state, row, overflow) => {
    const situation = { ...PLAIN, ...state };
    const riding = ridesRow(situation);
    expect((ALL.split(` `) as ComposerControl[]).filter((control) => riding[control]).join(` `)).toBe(row);
    expect(
        overflowRows(situation)
            .map(({ key }) => key)
            .join(` `),
    ).toBe(overflow);
});

// Hands-off, the reader asks for the hold rather than for the landing they already have.
it(`words the landing answer as keeping a chat separate where the words are plain`, () => {
    const land = (state: Partial<ComposerControlSituation>) => {
        const row = overflowRows({ ...PLAIN, plain: true, ...state }).find(({ key }) => key === `land`);
        return [row?.label, row?.value];
    };
    expect([land({ lands: true }), land({ lands: false })]).toEqual([
        [`Keep changes out of your files`, `Off`],
        [`Keep changes out of your files`, `On`],
    ]);
});

// Nobody presses through every place hunting for one that takes.
it(`reads placement as locked once the first message fixed it`, () => {
    const placement = (state: Partial<ComposerControlSituation>) => overflowRows({ ...PLAIN, ...state }).find(({ key }) => key === `placement`);
    expect([placement({})?.locked, placement({ placementFixed: true })?.locked]).toEqual([undefined, true]);
});

// A control missing from the naming order would be set and said nowhere.
it(`names every control it can hold`, () => {
    expect(NAMED_ORDER.toSorted()).toEqual(CONTROL_ORDER.toSorted());
});
