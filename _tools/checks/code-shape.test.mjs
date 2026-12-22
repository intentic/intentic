// Pins how code-shape matches a measurement to what the base commit held: growth fails, and a rename, a reorder, a move,
// a git mv or a split carries the allowance it had (lib/shape.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { complexityOf, findingOf, ignoredBy, judge, lineCount, parseJsonc, partsOf, qualified } from "./lib/shape.mjs";

const METRICS = new Set([`file`, `lines`, `cyclomatic`, `cognitive`]);
const fn = (path, symbol, metric, value, line = 1) => ({ path, symbol, metric, value, line });
const file = (path, value) => ({ path, metric: `file`, value, line: 1 });

// The keys charged to the change: what a measurement holds past its entry plus what it borrowed.
const grownOf = (items, baseline, { lines = {}, gone = [] } = {}) => {
    const { keyed, lent } = judge({
        items,
        baseline: new Map(Object.entries(baseline)),
        measuredPath: () => true,
        metrics: METRICS,
        linesOf: (path) => (gone.includes(path) ? undefined : (lines[path] ?? items.find((item) => item.path === path && item.metric === `file`)?.value ?? 0)),
    });
    return [...keyed].filter(([key, item]) => item.value > (baseline[key] ?? 0) + (lent.get(key)?.count ?? 0)).map(([key]) => key);
};

test("an over-cap file that grows fails, and one that holds or shrinks passes", () => {
    assert.deepEqual(grownOf([file(`a.ts`, 710)], { "a.ts": 700 }), [`a.ts`]);
    assert.deepEqual(grownOf([file(`a.ts`, 650)], { "a.ts": 700 }), []);
});

test("a new file over 600 lines fails", () => {
    assert.deepEqual(grownOf([file(`b.ts`, 601)], {}), [`b.ts`]);
});

test("a function or a score past its baseline fails, and one new over the cap fails", () => {
    assert.deepEqual(grownOf([fn(`a.ts`, `foo`, `lines`, 151)], { "a.ts#foo#lines": 150 }), [`a.ts#foo#lines`]);
    assert.deepEqual(grownOf([fn(`a.ts`, `foo`, `cognitive`, 31)], { "a.ts#foo#cognitive": 30 }), [`a.ts#foo#cognitive`]);
    assert.deepEqual(grownOf([fn(`a.ts`, `bar`, `cyclomatic`, 21)], {}), [`a.ts#bar#cyclomatic`]);
});

test("a function renamed in its file keeps its allowance", () => {
    assert.deepEqual(grownOf([fn(`a.ts`, `bar`, `cognitive`, 30)], { "a.ts#foo#cognitive": 30 }), []);
    assert.deepEqual(grownOf([fn(`a.ts`, `bar`, `cognitive`, 31)], { "a.ts#foo#cognitive": 30 }), [`a.ts#bar#cognitive`]);
});

test("reordering functions of one name pairs each with its own entry", () => {
    const baseline = { "a.ts#x.<anonymous>#lines": 120, "a.ts#x.<anonymous>~2#lines": 150 };
    assert.deepEqual(grownOf([fn(`a.ts`, `x.<anonymous>`, `lines`, 150, 10), fn(`a.ts`, `x.<anonymous>`, `lines`, 120, 200)], baseline), []);
    // A new one of that name is the change's, whichever position it takes.
    const added = [fn(`a.ts`, `x.<anonymous>`, `lines`, 130, 5), fn(`a.ts`, `x.<anonymous>`, `lines`, 150, 10), fn(`a.ts`, `x.<anonymous>`, `lines`, 120, 200)];
    assert.deepEqual(grownOf(added, baseline), [`a.ts#x.<anonymous>~3#lines`]);
});

test("a function moved to another file keeps its allowance; a copy that leaves the original does not", () => {
    assert.deepEqual(grownOf([fn(`b.ts`, `foo`, `lines`, 150)], { "a.ts#foo#lines": 150 }), []);
    assert.deepEqual(grownOf([fn(`a.ts`, `foo`, `lines`, 150), fn(`b.ts`, `foo`, `lines`, 150)], { "a.ts#foo#lines": 150 }), [`b.ts#foo#lines`]);
    // Moved and renamed at once is two changes, and the second is not carried.
    assert.deepEqual(grownOf([fn(`b.ts`, `bar`, `lines`, 150)], { "a.ts#foo#lines": 150 }), [`b.ts#bar#lines`]);
});

test("a git mv of a big file carries the file and its functions", () => {
    const baseline = { "old/a.ts": 900, "old/a.ts#foo#cognitive": 40 };
    assert.deepEqual(grownOf([file(`new/a.ts`, 900), fn(`new/a.ts`, `foo`, `cognitive`, 40)], baseline, { gone: [`old/a.ts`] }), []);
});

test("a split carries what the source file gave up, and no more", () => {
    assert.deepEqual(grownOf([file(`d/a.ts`, 700), file(`d/b.ts`, 800)], { "d/a.ts": 1400 }), []);
    assert.deepEqual(grownOf([file(`d/a.ts`, 900), file(`d/b.ts`, 1200)], { "d/a.ts": 1400 }), [`d/b.ts`]);
    // A function moving into a file already over the cap is paid for by the file it left.
    assert.deepEqual(grownOf([file(`d/a.ts`, 650), file(`d/c.ts`, 760)], { "d/a.ts": 800, "d/c.ts": 700 }), []);
});

// fair-badger-o1w6 (2026-10-21): with any file's slack open to every other, ReviewPanel.vue's +3 took the last of an
// unrelated file's shrink and the untouched schemas/devices.ts, next in key order, was reported for it.
test("a file grows on no slack outside its own directory, so its growth is named on it and on nothing else", () => {
    const baseline = { "p/grew.ts": 700, "q/same.ts": 700, "r/shrank.ts": 900 };
    const lines = { "r/shrank.ts": 800 };
    assert.deepEqual(grownOf([file(`p/grew.ts`, 703), file(`q/same.ts`, 700)], baseline, { lines }), [`p/grew.ts`]);
    assert.deepEqual(grownOf([file(`p/grew.ts`, 700), file(`q/same.ts`, 704)], baseline, { lines }), [`q/same.ts`]);
    // Its own directory's shrink still pays for it: a split.
    assert.deepEqual(grownOf([file(`r/grew.ts`, 650)], { "r/shrank.ts": 900 }, { lines }), []);
});

test("a key names its file, its function without the ordinal, and its metric", () => {
    assert.deepEqual(partsOf(`a/b.ts#x.<anonymous>~2#cognitive`), { path: `a/b.ts`, symbol: `x.<anonymous>`, metric: `cognitive` });
    assert.deepEqual(partsOf(`a/b.ts`), { path: `a/b.ts`, metric: `file` });
});

test("an anonymous function is named after its nearest named enclosing function", () => {
    const named = qualified([
        { name: `outer`, startLine: 1, endLine: 50 },
        { name: `<anonymous>`, startLine: 2, endLine: 20 },
        { name: `<anonymous>`, startLine: 3, endLine: 10 },
        { name: `<anonymous>`, startLine: 60, endLine: 70 },
    ]);
    assert.deepEqual(
        named.map((each) => each.name),
        [`outer`, `outer.<anonymous>`, `outer.<anonymous>`, `<anonymous>`],
    );
});

test("the plugin's messages read as metric, score and name", () => {
    assert.deepEqual(complexityOf(`Function 'createApp' has Cognitive Complexity of 21. Maximum allowed is 20. [nested functions: +20]`), {
        metric: `cognitive`,
        score: 21,
        name: `createApp`,
    });
    assert.deepEqual(complexityOf(`Function '<arrow>' has cyclomatic complexity of 30. Maximum allowed is 20.`), { metric: `cyclomatic`, score: 30, name: `<arrow>` });
    assert.equal(complexityOf(`Rename symbol "x"`), undefined);
});

test("a finding says its number, and the cap or the number the base commit held", () => {
    assert.deepEqual(findingOf(fn(`a.ts`, `foo`, `cognitive`, 31, 12), 30), { path: `a.ts`, line: 12, why: "`foo` cognitive complexity 31, past the 30 the base commit held" });
    assert.deepEqual(findingOf(fn(`a.ts`, `foo`, `lines`, 101, 12), 0), { path: `a.ts`, line: 12, why: "`foo` 101 lines long, over the cap of 100 lines" });
    assert.deepEqual(findingOf(file(`a.ts`, 601), 0), { path: `a.ts`, line: 1, why: `601 lines, over the cap of 600` });
});

test("lines count as an editor numbers them, and the config's ignore list and comments read as oxlint reads them", () => {
    assert.equal(lineCount(`a\nb\n`), 2);
    assert.equal(lineCount(`a\nb`), 2);
    const ignored = ignoredBy([`**/dist`, `**/dist-*`, `_editor/web/public/ext-shims`]);
    assert.equal(ignored(`x/dist/a.js`), true);
    assert.equal(ignored(`x/dist-web/a.js`), true);
    assert.equal(ignored(`_editor/web/public/ext-shims/a.js`), true);
    assert.equal(ignored(`x/distant/a.js`), false);
    assert.deepEqual(parseJsonc(`{\n  // a "comment"\n  "a": "./x//y", /* b */\n  "b": [1, 2,],\n}`), { a: `./x//y`, b: [1, 2] });
});
