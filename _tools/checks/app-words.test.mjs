// Pins which of the app's words count as said by the web, since one missed is reported as a word to drop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { leftBehind } from "./app-words.mjs";

test("a word no web view says is found, unless a table carries it, a prefix builds it, or it is the app's own", () => {
    const list = ["# Session menu.", "a.called", "a.tabled", "a.built.one", "a.dropped", "a.inProse", "ui.action.close", "", "# ONLY THE APP SAYS THESE: why.", "a.shortcut"].join("\n");
    const sources = [
        ["_editor/web/src/a.ts", "t(`a.called`);\nconst ROWS = [{ label: `a.tabled` }];\nt(`a.built.${kind}`);\n// was `a.inProse`"],
        ["_editor/ui/src/b.vue", "{{ t(`action.close`) }}"],
    ];
    assert.deepEqual(leftBehind(list, sources), [
        { key: "a.dropped", line: 5 },
        { key: "a.inProse", line: 6 },
    ]);
});
