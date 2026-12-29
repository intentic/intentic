import { type Name, orderOf } from "./rounds.js";

const order = Array.from({ length: 12 }, (_, round) => orderOf(round));

test("the side that goes first is the other one in the next round", () => {
    expect(order.slice(0, 4).flat().join("")).toBe("abbaabba");
    expect(order.filter(([first]) => first === "a")).toHaveLength(6);
});

test("a computer that grows slower all the while does so to both sides alike", () => {
    const when = (name: Name): number => order.flat().reduce((sum, one, at) => sum + (one === name ? at : 0), 0);
    expect(when("a")).toBe(when("b"));
});
