// Pins which of the app's words count as said by the web, since one missed is reported as a word to drop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { leftBehind, unmade } from "./app-words.mjs";

test("a word no web view says is found, unless a table carries it, a prefix builds it, or it is the app's own", () => {
    const list = ["# Session menu.", "a.called", "a.tabled", "a.built.one", "a.dropped", "a.inProse", "a.inBlock", "a.inMarkup", "ui.action.close", "", "# ONLY THE APP SAYS THESE: why.", "a.shortcut"].join("\n");
    const sources = [
        ["_editor/web/src/a.ts", "t(`a.called`);\nconst ROWS = [{ label: `a.tabled` }];\nt(`a.built.${kind}`);\n// was `a.inProse`\n/* was\n   `a.inBlock` */"],
        ["_editor/ui/src/b.vue", "<!-- was\n     `a.inMarkup` --> {{ t(`action.close`) }}"],
    ];
    assert.deepEqual(leftBehind(list, sources), [
        { key: "a.dropped", line: 5 },
        { key: "a.inProse", line: 6 },
        { key: "a.inBlock", line: 7 },
        { key: "a.inMarkup", line: 8 },
    ]);
});

test("a word the app's code names is found when no values file makes it", () => {
    const code = [["App.kt", "val a = R.string.a_card_listed\nval b = R.string.by_hand\nval c = R.string.a_card_missing\nval d = R.string.a_card_missing\nval e = android.R.string.cancel"]];
    const values = [
        ["values/strings.xml", '<string name="a_card_listed">Listed</string>'],
        ["values/own.xml", '<string name="by_hand" translatable="false">Mine</string>'],
    ];
    assert.deepEqual(unmade(code, values), [{ name: "a_card_missing", path: "App.kt", line: 3 }]);
});
