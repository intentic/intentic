// Pins which second lines row-lines reads as fixed: written out or one bare lookup, never one with a value in it or one a
// condition chose.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules } from "./row-lines.mjs";

const [rule] = rules;
const PATH = "_editor/web/src/features/settings/Sample.vue";
const sites = (template) => findSites(rule, PATH, `<template>\n${template}\n</template>\n`).sites.map(({ line }) => line);

test("a line that reads the same on every visit is one", () => {
    assert.deepEqual(sites('<RowGroup>\n<Row :title="t(`a.b`)" :description="t(`a.c`)" />\n</RowGroup>'), [3]);
    assert.deepEqual(sites('<DisclosureRow description="Group by module" />'), [2]);
    assert.deepEqual(sites("<Row>\n<template #description>\n{{ t(`a.c`) }}\n</template>\n</Row>"), [3]);
});

test("a fact, a line a condition chose and a component that is no row are not", () => {
    assert.deepEqual(sites('<Row :description="address" />'), []);
    assert.deepEqual(sites('<Row :description="t(`a.held`, { held, when: when(at) })" />'), []);
    assert.deepEqual(sites('<Row :description="on ? t(`a.on`) : t(`a.off`)" />'), []);
    assert.deepEqual(sites('<Modal :description="t(`a.c`)" />'), []);
    assert.deepEqual(sites("<Row><template #description>{{ address }}</template></Row>"), []);
    assert.deepEqual(sites('<Row><template v-if="held" #description>{{ t(`a.held`) }}</template></Row>'), []);
});

test("a line that has to stay in sight says why above its row", () => {
    assert.deepEqual(sites('<!-- allow(row-lines): what leaves this machine -->\n<Row\n:title="t(`a.b`)"\n:description="t(`a.c`)"\n/>'), []);
});
