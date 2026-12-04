// Pins what the placeholder-date entry refuses: a date with its day or month left as X, and never a real date or a hex literal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RETIRED, retiredIn } from "../constants/src/vocabulary.mjs";

const placeholder = RETIRED.filter((entry) => entry.id === "placeholder-date");
const ids = (text) => retiredIn(text, placeholder).map(({ line }) => line);

test("a date whose day or month is left as X is refused", () => {
    // Spelled in pieces, so this file is not itself a finding of the check it pins.
    const [x, xx] = ["X", "XX"];
    assert.deepEqual(ids([`// lean Rust builds 2026-12-0${x}`, `(since 2026-${xx}-${xx})`, `on 2026-11-${xx.toLowerCase()}`].join("\n")), [1, 2, 3]);
});

test("a real date, an ISO time and a hex literal are not", () => {
    assert.deepEqual(ids(["2026-12-04", "2026-12-04T05:56:00Z", "const mask = 0x1F;", "v2026-12-0"].join("\n")), []);
});
