// Pins what folds reads as a fold drawn by hand: a press that says it is open, unless what it opens is over the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules } from "./folds.mjs";

const [rule] = rules;
const BOARD = "_editor/web/src/features/agents/board/Sample.vue";
const sites = (template, path = BOARD) => (rule.subjects(path) ? findSites(rule, path, `<template>\n${template}\n</template>\n`).sites.map(({ line }) => line) : []);

test("a press that says whether it is open is a fold drawn by hand", () => {
    assert.deepEqual(sites('<div>\n<button type="button" :aria-expanded="open" @click="open = !open">Can wait</button>\n<ul v-if="open" />\n</div>'), [3]);
    assert.deepEqual(sites('<component :is="mobile ? `button` : `span`" v-bind:aria-expanded="open" />'), [2]);
    assert.deepEqual(sites("<details><summary>More</summary></details>"), [2]);
    assert.deepEqual(sites('<DisclosureRow title="More" />'), [2]);
});

test("a <Fold>, a press it hands out, and what opens over the page are not", () => {
    assert.deepEqual(sites('<Fold v-model:open="open"><template #head>Can wait</template></Fold>'), []);
    assert.deepEqual(sites('<Fold v-slot="{ press }"><button v-bind="press">3 more</button></Fold>'), []);
    assert.deepEqual(sites('<button aria-haspopup="dialog" :aria-expanded="open" />'), []);
    assert.deepEqual(sites("<!-- :aria-expanded is the kit's -->\n<p />"), []);
});

test("every part of the board is read, and nothing past it", () => {
    const fold = '<button :aria-expanded="open" />';
    for (const part of ["features/agents/board/batches", "features/agents/metrics", "features/agents/away", "features/asks", "parts/fleet"]) {
        assert.deepEqual(sites(fold, `_editor/web/src/${part}/Sample.vue`), [2], part);
    }
    assert.deepEqual(sites(fold, "_editor/web/src/features/settings/Sample.vue"), []);
});

test("what is no fold says why above it", () => {
    assert.deepEqual(sites('<!-- allow(folds): a pane its reader sizes by its edge -->\n<button\ntype="button"\n:aria-expanded="open"\n/>'), []);
});
