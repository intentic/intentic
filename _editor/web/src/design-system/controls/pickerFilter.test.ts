import { filterPickerGroups, type PickerGroup } from "../../../../ui/src/components/forms/picker";

/* What a Picker's filter leaves: the palette's own matching, so the same words find the same rows in both. */

const MODELS: readonly PickerGroup[] = [
    { label: `Claude`, options: [{ value: `sonnet`, label: `Sonnet 5.6` }, { value: `opus`, label: `Opus 5.6`, description: `most capable` }] },
    { label: `Local`, options: [{ value: `mini`, label: `Mini` }, { value: `mini-opus`, label: `Mini Opus` }] },
];
const found = (query: string): string[] => filterPickerGroups(MODELS, query).flatMap((group) => group.options.map(({ value }) => value));

test(`finds a row by words from its group and its own name, in any order`, () => {
    expect([found(`opus claude`), found(`claude opus`), found(`claude`)]).toEqual([[`opus`], [`opus`], [`sonnet`, `opus`]]);
    expect([found(`capable`), found(`gpt`)]).toEqual([[`opus`], []]);
});

test(`puts the name someone typed the start of first, its group above the rest`, () => {
    expect(found(`mini`)).toEqual([`mini`, `mini-opus`]);
    expect(found(`opus`)).toEqual([`opus`, `mini-opus`]);
});

test(`leaves the list as given while nothing is typed`, () => {
    expect(filterPickerGroups(MODELS, `  `)).toBe(MODELS);
});
