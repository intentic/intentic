// Pins what skip-if-requires reads as a bare stand-down: a skipIf/runIf/todoIf/if whose condition is anything but
// requirements' `runs`, and never one built from them, however many are joined, nor a shape quoted in prose.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { fromRequirements, rules } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `skip-if-requires`);
const lines = (text) => findSites(rule, `src/a.test.ts`, text).sites.map(({ line }) => line);

test("a stand-down on a bare condition is a site, whichever modifier and whatever it asks", () => {
    const text = [
        'test.skipIf(process.platform === "win32")("modes", () => {});',
        'describe.skipIf(!hasFfmpeg)("glance", () => {});',
        'it.runIf(existsSync("/usr/bin/wmctrl"))("lists a window", () => {});',
        "test.if(process.getuid?.() === 0)(\"as root\", async () => {});",
        'test.todoIf(binary === undefined)("muse", () => {});',
        "describe.skipIf(",
        '    !existsSync("/usr/bin/dbus-daemon"),',
        ')("the bus", () => {});',
    ].join("\n");
    assert.deepEqual(lines(text), [1, 2, 3, 4, 5, 6]);
    assert.match(findSites(rule, `src/a.test.ts`, text).sites[0].why, /\.skipIf\(process\.platform === "win32"\).*requires\(condition, why\)/u);
});

test("a requirement mixed with a bare condition is still a site", () => {
    assert.deepEqual(lines('test.skipIf(!raster.runs || process.platform === "win32")("draws", () => {});'), [1]);
});

test("a condition built from requirements' runs is not: one, several joined, negated as a group, across lines", () => {
    const text = [
        'const raster = requires(onPath("pdftoppm"), "pdftoppm to draw pages");',
        'test.skipIf(!raster.runs)(raster.title("draws a page"), () => {});',
        'test.skipIf(!poppler.runs || !ocr.runs)(ocr.title("reads the text layer"), async () => {});',
        'describe.skipIf(!(terminal.runs && python.runs))("the REPL", () => {});',
        'test.runIf(needs.chromium.runs)("launches", () => {});',
        "test.skipIf(",
        "    !terminal.runs ||",
        "    !python.runs,",
        ')("a poll", () => {});',
    ].join("\n");
    assert.deepEqual(lines(text), []);
    assert.equal(fromRequirements("!a.runs || !b?.runs && !(c.runs)"), true);
    assert.equal(fromRequirements("!a.runs || !b"), false);
    assert.equal(fromRequirements("!a.running"), false);
});

test("a plain skip, and a stand-down quoted in a string or a comment, are not stand-downs here", () => {
    const text = [
        'test.skip("not yet", () => {});',
        'expect(scan("test.skipIf(process.platform === `win32`)")).toEqual([]);',
        '// test.skipIf(process.platform === "win32") reads the ambient machine',
        "/* describe.skipIf(!hasRg) */",
    ].join("\n");
    assert.deepEqual(lines(text), []);
});

test("a site that says why is excused, on its line or in the comment block above it, and only with a reason", () => {
    assert.deepEqual(lines('it.skipIf(vector.suite !== "hsig/1")("signs", () => {}); // allow(skip-if-requires): a property of the vector, not the machine'), []);
    assert.deepEqual(lines('// allow(skip-if-requires): a property of the vector, not the machine\nit.skipIf(vector.suite !== "hsig/1")("signs", () => {});'), []);
    assert.deepEqual(lines('// allow(skip-if-requires):\nit.skipIf(vector.suite !== "hsig/1")("signs", () => {});'), [2]);
});
