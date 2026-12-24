import { groupCountLabel, groupPassOn, rowAfterGroup } from "./reviewGroupPass";

const rows = (keys: string): readonly { key: string }[] => [...keys].map((key) => ({ key }));

// One click ticks the rest of a partly read group, and a second un-ticks it, the only undo short of N row clicks.
it.each([
    [`untouched`, `z`, true, `3`],
    [`partly read`, `bz`, true, `1/3`],
    [`read`, `abc`, false, `3`],
])(`ticks a group that is %s, counting only its own rows`, (_name, viewed, on, label) => {
    expect(groupPassOn(rows(`abc`), new Set(viewed))).toBe(on);
    expect(groupCountLabel(rows(`abc`), new Set(viewed))).toBe(label);
});

it.each([
    [`the next group`, `ab`, `c`],
    [`the row after a group in pieces`, `ad`, `e`],
    [`nowhere from the last group`, `e`, undefined],
    [`nowhere from a folded group`, `xy`, undefined],
])(`moves on to %s`, (_name, group, next) => {
    expect(rowAfterGroup(rows(`abcde`), rows(group))?.key).toBe(next);
});
