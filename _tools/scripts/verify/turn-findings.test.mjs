// Pins which of a check's findings a change is charged with (verify-push.mjs). The case worth a test is the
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

test("a finding the snapshot printed too is standing, and the turn is told so rather than charged", () => {
    const live = [verdict("paths", [DEAD_KEY])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("paths", [DEAD_KEY])], true));
    assert.deepEqual(judged.added, []);
    assert.deepEqual(judged.unsure, []);
});

test("a finding the snapshot did not print is the turn's, and headings are never mistaken for one", () => {
    const live = [verdict("paths", [DEAD_KEY, LITERAL])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("paths", [DEAD_KEY])], true));
    assert.deepEqual(judged.added, [LITERAL]);
    assert.deepEqual(judged.unsure, []);
});

test("a standing finding that moved down the file is the same finding", () => {
    const moved = LITERAL.replace(":1177:", ":1203:");
    const [judged] = judgeAgainstBase([verdict("paths", [moved])], atBase([verdict("paths", [LITERAL])], true));
    assert.deepEqual(judged.added, []);
});

// THE REGRESSION. i18n-keys `needs: "node_modules"`; a snapshot that was not lent an install could not have found
// anything there, so none of what the live run found is evidence of what this turn did.
test("a check the snapshot could not run charges the turn with nothing, and still reports what was found", () => {
    const live = [verdict("i18n-keys", [DEAD_KEY, OTHER_DEAD_KEY])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("i18n-keys", [], { ok: true })], false));
    assert.deepEqual(judged.added, [], "a turn that touched none of the files this check reads must not be sent back for it");
    assert.deepEqual(judged.unsure, [DEAD_KEY, OTHER_DEAD_KEY], "and the findings must still reach whoever is reading");
});

test("a check the snapshot could not run is not credited with passing either", () => {
    // `ok: true` from a blind snapshot is a vacuous pass; reading it as "passing at HEAD, failing now" would blame the turn
    // for the whole check the moment its findings arrive in a shape the finding pattern misses.
    const live = [verdict("i18n-literals", ["a finding in no recognised shape"])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("i18n-literals", [], { ok: true })], false));
    assert.deepEqual(judged.added, []);
});

test("once the snapshot has the install, the same check is judged line by line again", () => {
    const live = [verdict("i18n-keys", [DEAD_KEY, OTHER_DEAD_KEY])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("i18n-keys", [DEAD_KEY])], true));
    assert.deepEqual(judged.added, [OTHER_DEAD_KEY], "a genuinely new finding is still the turn's, and still fails the gate");
    assert.deepEqual(judged.unsure, []);
});

test("blindness is about the snapshot's position, not about which check it is", () => {
    assert.equal(blindAtBase(verdict("i18n-keys", []), false), true, "needs node_modules, and none were lent");
    assert.equal(blindAtBase(verdict("i18n-keys", []), true), false, "needs node_modules, and they were lent");
    assert.equal(blindAtBase(verdict("paths", []), false), false, "reads the checkout, so an install was never the question");
    assert.equal(blindAtBase(verdict("paths", [], { measured: false }), true), true, "exited `could not measure`: it never looked");
});

test("with no snapshot at all every finding is the turn's, which is the safe direction to be wrong in", () => {
    const [judged] = judgeAgainstBase([verdict("i18n-keys", [DEAD_KEY])], undefined);
    assert.deepEqual(judged.added, [DEAD_KEY]);
    assert.deepEqual(judged.unsure, []);
});

test("a check that passed on the base and fails now is the caller's even when its lines are unrecognisable", () => {
    const live = [verdict("paths", ["nothing here names a location"])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("paths", [], { ok: true })], true));
    assert.deepEqual(judged.added, ["paths passed before this change and fails now"]);
});

test("findings are a multiset: a second copy of a standing finding is the change's", () => {
    const live = [verdict("silent-catch", [`  - a.ts:3  empty catch block`, `  - a.ts:9  empty catch block`])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("silent-catch", [`  - a.ts:3  empty catch block`])], true));
    assert.deepEqual(judged.added, [`  - a.ts:9  empty catch block`]);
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

test("a finding that only followed its file to a new path is the same finding, not the turn's", () => {
    const before = "  - _extensions/old/src/locales/en.json: view.next";
    const moved = "  - _extensions/new/src/locales/en.json: view.next";
    const renames = new Map([["_extensions/new/src/locales/en.json", "_extensions/old/src/locales/en.json"]]);
    const base = atBase([verdict("paths", [before])], true);
    // Told nothing of the move, it reads as a new finding under a new name.
    assert.deepEqual(judgeAgainstBase([verdict("paths", [moved])], base)[0].added, [moved]);
    const [judged] = judgeAgainstBase([verdict("paths", [moved])], base, undefined, renames);
    assert.deepEqual(judged.added, []);
    // A second finding in the moved file is still the turn's.
    const extra = "  - _extensions/new/src/locales/en.json: view.other";
    assert.deepEqual(judgeAgainstBase([verdict("paths", [moved, extra])], base, undefined, renames)[0].added, [extra]);
});

// A finding that states a count changes its words when the count changes. A change that took one file out of a crowded
// directory once read as having added "31 files" because the base said "32 files".
test("a standing finding whose count fell is the base's finding made smaller, not the change's", () => {
    const live = [verdict("layout", ["  - _editor/web/src/app: 31 files"])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("layout", ["  - _editor/web/src/app: 32 files"])], true));
    assert.deepEqual(judged.added, []);
});

test("a standing finding whose count rose is the change's", () => {
    const live = [verdict("layout", ["  - _editor/web/src/app: 33 files"])];
    const [judged] = judgeAgainstBase(live, atBase([verdict("layout", ["  - _editor/web/src/app: 32 files"])], true));
    assert.deepEqual(judged.added, ["  - _editor/web/src/app: 33 files"]);
});

test("one base finding stands for one smaller finding, and a number inside a name is no count", () => {
    const base = [verdict("layout", ["  - a/b: 32 files"])];
    const [twice] = judgeAgainstBase([verdict("layout", ["  - a/b: 31 files", "  - a/b: 30 files"])], atBase(base, true));
    assert.equal(twice.added.length, 1);
    assert.equal(noWorseThan("  - src/file1.ts: 1 spelling(s), the baseline allows 0", "  - src/file2.ts: 1 spelling(s), the baseline allows 0"), false);
    assert.equal(noWorseThan("  - src/a.ts: 1 silent catch(es), the baseline allows 0", "  - src/a.ts: 2 silent catch(es), the baseline allows 0"), true);
    assert.equal(noWorseThan("  - src/a.ts: 1 silent catch(es), the baseline allows 1", "  - src/a.ts: 2 silent catch(es), the baseline allows 0"), false);
});

// A rule over one file compares it with the base commit's itself (checks/lib/file-rules.mjs), and its answer is taken as it is.
test("a verdict that says what the change added is not compared again", () => {
    const rule = { ...verdict("buttons", ["  - src/A.vue:4  names no tier"]), added: ["  - src/A.vue:4  names no tier"] };
    assert.deepEqual(judgeAgainstBase([rule], new Map()), [{ verdict: rule, added: rule.added, unsure: [] }]);
});
