// Pins what editor-module-mock reads as replacing an app module by path in an editor suite: a jest.mock (or Bun's
// mock.module) of a relative or `@/` specifier, and never one of a third-party or workspace package, nor a quoted one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `editor-module-mock`);
const SUITE = `_editor/web/src/workbench/window/useLayout.test.ts`;
const lines = (text) => findSites(rule, SUITE, text).sites.map(({ line }) => line);

test("a mock of the app's own module by path is a site: relative, the @/ alias, broken across lines, through mock.module", () => {
    const text = [
        'jest.mock("../../app/storage/activeSandbox", () => ({ activeSandboxId: ref("a") }));',
        "jest.mock('./useLayoutState');",
        "jest.mock(`@/models/fleet/useAgents`, () => ({}));",
        "jest.mock(",
        '    "../navigation/navigation",',
        "    () => ({ installNavigation: jest.fn() }),",
        ");",
        'mock.module("./floating", () => ({ floating: false }));',
    ].join("\n");
    assert.deepEqual(lines(text), [1, 2, 3, 4, 8]);
    assert.match(findSites(rule, SUITE, text).sites[0].why, /jest\.mock\("\.\.\/\.\.\/app\/storage\/activeSandbox"\)/u);
});

test("a third-party or workspace package, a browser global and a quoted mock are not sites", () => {
    const text = [
        'jest.mock("vue-router", () => ({ useRoute: () => route }));',
        'jest.mock("@intentic/ui/format", () => ({ formatElapsed: String }));',
        'jest.mock("posthog-js", () => ({ default: { capture: jest.fn() } }));',
        'stubGlobal("navigator", { clipboard });',
        '// jest.mock("./x") would replace the module for the whole file',
        'expect(rewrite("jest.mock(\\"./x\\")")).toBe("");',
    ].join("\n");
    assert.deepEqual(lines(text), []);
});

test("only the web editor's suites are subjects", () => {
    assert.equal(rule.subjects(SUITE), true);
    assert.equal(rule.subjects(`_editor/web/src/workbench/window/useLayout.ts`), false);
    assert.equal(rule.subjects(`_sandbox/sandbox/src/agent/run.test.ts`), false);
    assert.equal(rule.subjects(`_editor/ui/src/lib/tone.test.ts`), false);
});

test("a site that says why is excused, on its line or in the comment block above it, and only with a reason", () => {
    assert.deepEqual(lines('// allow(editor-module-mock): the module reads import.meta.env at load, before any provide\njest.mock("./env");'), []);
    assert.deepEqual(lines('// allow(editor-module-mock):\njest.mock("./env");'), [2]);
});
