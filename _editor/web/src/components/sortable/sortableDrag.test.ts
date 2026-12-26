import { movedOrder, slotAt } from "./sortableDrag";

it.each([
    [0, 2, `bcad`],
    [3, 0, `dabc`],
    [1, 9, `acdb`],
    [1, -1, `bacd`],
])(`moves the item at %i to %i, kept inside the list`, (from, to, order) => {
    expect(movedOrder([...`abcd`], from, to).join(``)).toBe(order);
});

it(`lands on the slot whose middle is nearest`, () => {
    expect([0, 41, 43, 100, 500].map((y) => slotAt(y, [20, 64, 108]))).toEqual([0, 0, 1, 2, 2]);
});
