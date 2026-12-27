import assert from "node:assert/strict";
import { test } from "node:test";
import { spaceArcFlags } from "./arcs.mjs";

test("flags packed against each other and the next number are written apart", () => {
    assert.equal(spaceArcFlags("M1 2a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83z"), "M1 2a7.808 7.808 0 0 0 -1.829 -1A8.975 8.975 0 0 0 5.984 5.83z");
});

test("one command may carry several arcs", () => {
    assert.equal(spaceArcFlags("a1 1 0 01.5.5 1 1 0 10-2 0"), "a1 1 0 0 1 .5 .5 1 1 0 1 0 -2 0");
});

test("a path with no arc is left alone", () => {
    assert.equal(spaceArcFlags("M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272"), "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272");
});

test("an arc missing a number is refused", () => {
    assert.throws(() => spaceArcFlags("a1 1 0 0 1 5"));
});
