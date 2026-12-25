import { indexAmong, moveEntry } from "./tab-order.js";

const isOpen = (tab: { open: boolean }): boolean => tab.open;
// A strip as its ids in order, a closed tab the window still holds in capitals.
const strip = (ids: string): Map<string, { open: boolean }> => new Map([...ids].map((id) => [id, { open: id === id.toLowerCase() }]));

test.each<[string, string, number, string]>([
    ["abcd", "d", 1, "adbc"],
    ["abcd", "a", 3, "bcda"],
    ["abcd", "c", 0, "cabd"],
    // A place past the end is the end, and before the start is the start.
    ["abc", "a", 99, "bca"],
    ["bca", "a", -4, "abc"],
    // Places count only the open tabs: a closed one is stepped over.
    ["aXbc", "c", 1, "aXcb"],
    // To where it already is, or a tab not there: nothing changes.
    ["ab", "b", 1, "ab"],
    ["ab", "z", 0, "ab"],
])("in the strip %s, moving %s to %i leaves %s", (before, id, place, after) => {
    const order = strip(before);
    expect(moveEntry(order, id, place, isOpen)).toBe(before !== after);
    expect([...order.keys()].join("")).toBe(after);
});

test("a tab's place is counted among the open ones", () => {
    expect(["b", "X", "z"].map((id) => indexAmong(strip("aXbc"), id, isOpen))).toEqual([1, -1, -1]);
});
