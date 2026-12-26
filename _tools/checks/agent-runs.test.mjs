// Pins which starts agent-runs reads as unsaid: words with no run, in a script or a template, and an extension's launch card
// with no run button in the package; never a composer opened empty, nor a start that hands its run on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./agent-runs.mjs";
import { findSites } from "./lib/file-rules.mjs";

const [rule] = rules;
const treeOf = (files) => ({ paths: () => Object.keys(files), read: (path) => files[path] });
const sites = (path, text, files = {}) => findSites(rule, path, text, treeOf({ [path]: text, ...files })).sites.map(({ line }) => line);
const SCRIPT = "_editor/web/src/features/run/sample.ts";
const VIEW = "_editor/web/src/features/run/Sample.vue";

test("words with no run are a start nobody was told the model of", () => {
    assert.deepEqual(sites(SCRIPT, "startAgent(`Move these, (all) of them`);\nstartAgent(brief({ a, b }), undefined, undefined, { shared: true });\nstartFix({ title, reason });"), [1, 2, 3]);
    assert.deepEqual(sites(VIEW, "<template>\n<Button @click=\"startAgent(t(`a.b`, { x }))\" />\n</template>"), [2]);
});

test("a run handed on, a composer opened empty and a member of that name are not", () => {
    assert.deepEqual(sites(SCRIPT, "startAgent(brief({ a, b }), undefined, run);\nstartFix(\n    { title },\n    picker.model.value,\n);"), []);
    assert.deepEqual(sites(VIEW, '<template>\n<Button @run="(run) => startAgent(brief(), undefined, run)" @click="startAgent()" />\n</template>'), []);
    assert.deepEqual(sites(SCRIPT, "startAgent();\nstartAgent(undefined, undefined, undefined, { inPlace: true });\nseams.startAgent(brief, run);\nrestartAgent();"), []);
});

test("a start that is no button's says why", () => {
    assert.deepEqual(sites(SCRIPT, "// allow(agent-runs): said aloud\nstartAgent(text);"), []);
});

test("an extension's launch card needs a run button somewhere in its package", () => {
    const [path, text] = ["_extensions/sample/src/press.ts", "await api.chat.launchAgent(card, () => post(route));"];
    assert.deepEqual(sites(path, text), [1]);
    assert.deepEqual(sites(path, text, { "_extensions/other/src/View.vue": "<AgentRunButton />" }), [1]);
    assert.deepEqual(sites(path, text, { "_extensions/sample/src/View.vue": "<AgentRunButton\n:picker />" }), []);
});
