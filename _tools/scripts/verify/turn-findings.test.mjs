// Pins which of a check's findings a change is charged with (verify-turn.mjs). The case worth a test is the
// third answer: a check the base snapshot was in no position to run reports lines that are neither known-new nor
// known-standing, and treating those as new once meant whichever turn happened to be running while `i18n-keys` was failing
// was sent back to fix ten findings it had not written.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noWorseThan } from "../../checks/lib/added.mjs";
import { blindAtBase, findingCounts, judgeAgainstBase, problemLines } from "./turn-findings.mjs";

// The shape _tools/checks/run.mjs emits per check, with `lines` where a real one writes its findings to stderr.
const verdict = (id, lines, { ok = false, measured = true } = {}) => ({
    id,
    file: `${id}.mjs`,
    gate: "code",
    ok,
    measured,
    stdout: "",
    stderr: lines.length === 0 ? "" : `A heading naming no location:\n${lines.join("\n")}\n`,
});

// What reportsAt() builds out of the snapshot's run, assembled here the same way so the test exercises the real
// pairing of `blind` with the lines beside it.
const atBase = (verdicts, lentModules) => new Map(verdicts.map((one) => [one.id, { ok: one.ok, lines: problemLines(one), blind: blindAtBase(one, lentModules) }]));

const DEAD_KEY = "  - _extensions/automations/src/locales/en.json: automationsView.next";
const OTHER_DEAD_KEY = "  - _extensions/workflows/src/locales/en.json: workflowsView.pickOneInChat";
const LITERAL = '  - _editor/web/src/features/workspace/changes/ReviewPanel.vue:1177: "no upstream yet"';

const addedBy = (now, before) => judgeAgainstBase([verdict("dead-code", now)], atBase([verdict("dead-code", before)], true))[0].added;

test("only what the base did not print is the change's, whatever line it moved to or how its count fell", () => {
    const moved = LITERAL.replace(":1177:", ":1203:");
    const crowded = (count) => `  - _editor/web/src/app: ${count} files`;
    for (const [now, before, added] of [
        [[DEAD_KEY], [DEAD_KEY], []],
        [[DEAD_KEY, LITERAL], [DEAD_KEY], [LITERAL]],
        [[moved], [LITERAL], []],
        // A multiset: a second copy of a standing finding is the change's.
        [["  - a.ts:3  empty", "  - a.ts:9  empty"], ["  - a.ts:3  empty"], ["  - a.ts:9  empty"]],
        // A finding that states a count changes its words when the count changes. A change that took one file out of a
        // crowded directory once read as having added "31 files" because the base said "32 files".
        [[crowded(31)], [crowded(32)], []],
        [[crowded(33)], [crowded(32)], [crowded(33)]],
        // One base finding stands for one smaller finding.
        [[crowded(31), crowded(30)], [crowded(32)], [crowded(30)]],
    ]) {
        assert.deepEqual(addedBy(now, before), added);
    }
    // A number inside a name is no count, and one count that fell does not excuse another that rose.
    assert.equal(noWorseThan("  - src/file1.ts: 1 site(s), allowed 0", "  - src/file2.ts: 1 site(s), allowed 0"), false);
    assert.equal(noWorseThan("  - src/a.ts: 1 site(s), allowed 1", "  - src/a.ts: 2 site(s), allowed 0"), false);
});

// THE REGRESSION. i18n-keys `needs: "node_modules"`; a snapshot that was not lent an install could not have found
// anything there, so none of what the live run found is evidence of what this turn did.
test("a check the snapshot could not run charges the turn with nothing, and still reports what was found", () => {
    const live = [verdict("i18n-keys", [DEAD_KEY, OTHER_DEAD_KEY])];
    const [blind] = judgeAgainstBase(live, atBase([verdict("i18n-keys", [], { ok: true })], false));
    assert.deepEqual([blind.added, blind.unsure], [[], [DEAD_KEY, OTHER_DEAD_KEY]]);
    const [seeing] = judgeAgainstBase(live, atBase([verdict("i18n-keys", [DEAD_KEY])], true));
    assert.deepEqual([seeing.added, seeing.unsure], [[OTHER_DEAD_KEY], []]);
    assert.equal(blindAtBase(verdict("lockfile-drift", []), false), false, "reads the checkout, so an install was never the question");
    assert.equal(blindAtBase(verdict("dead-code", [], { measured: false }), true), true, "exited `could not measure`: it never looked");
});

test("with no snapshot, or a check that passed on the base and fails now in lines no one can read, the change is charged", () => {
    assert.deepEqual(judgeAgainstBase([verdict("i18n-keys", [DEAD_KEY])], undefined)[0].added, [DEAD_KEY]);
    const live = [verdict("dead-code", ["nothing here names a location"])];
    assert.equal(judgeAgainstBase(live, atBase([verdict("dead-code", [], { ok: true })], true))[0].added.length, 1);
    // A blind snapshot's pass vouches for nothing.
    const keys = [verdict("i18n-literals", ["a finding in no recognised shape"])];
    assert.deepEqual(judgeAgainstBase(keys, atBase([verdict("i18n-literals", [], { ok: true })], false))[0].added, []);
});

test("with the tree to read, a finding is keyed by the source it anchors to, so which of two alike moved is known", () => {
    const root = mkdtempSync(join(tmpdir(), "findings-"));
    const base = mkdtempSync(join(tmpdir(), "findings-base-"));
    try {
        writeFileSync(join(base, "a.ts"), "try { one(); } catch {}\n");
        writeFileSync(join(root, "a.ts"), "// moved down\ntry { one(); } catch {}\ntry { two(); } catch {}\n");
        const before = new Map([["silent-catch", { ok: false, lines: new Map(), findings: findingCounts(verdict("silent-catch", [`  - a.ts:1  empty catch block`]), base), blind: false }]]);
        const live = [verdict("silent-catch", [`  - a.ts:2  empty catch block`, `  - a.ts:3  empty catch block`])];
        assert.deepEqual(judgeAgainstBase(live, before, root)[0].added, [`  - a.ts:3  empty catch block`]);
    } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(base, { recursive: true, force: true });
    }
});

test("a finding that only followed its file to a new path is the same finding, and another in that file is the turn's", () => {
    const base = atBase([verdict("dead-code", ["  - src/old/en.json: view.next"])], true);
    const live = [verdict("dead-code", ["  - src/new/en.json: view.next", "  - src/new/en.json: view.other"])];
    const [judged] = judgeAgainstBase(live, base, undefined, new Map([["src/new/en.json", "src/old/en.json"]]));
    assert.deepEqual(judged.added, ["  - src/new/en.json: view.other"]);
});

// A rule over one file compares it with the base commit's itself (checks/lib/file-rules.mjs), and its answer is taken as it is.
test("a verdict that says what the change added is not compared again", () => {
    const rule = { ...verdict("buttons", ["  - src/A.vue:4  names no tier"]), added: ["  - src/A.vue:4  names no tier"] };
    assert.deepEqual(judgeAgainstBase([rule], new Map()), [{ verdict: rule, added: rule.added, unsure: [] }]);
});
