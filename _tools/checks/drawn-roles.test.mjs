// Pins which class lists drawn-roles reads as one of the kit's roles spelled out by hand, and which only share a word with one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./drawn-roles.mjs";
import { findSites } from "./lib/file-rules.mjs";

const [rule] = rules;
const PATH = "_editor/web/src/features/settings/Sample.vue";
const said = (template) => findSites(rule, PATH, `<template>\n${template}\n</template>\n`).sites.map(({ why }) => why.split(":")[0]);
const saidIn = (script) => findSites(rule, PATH.replace(".vue", ".ts"), script).sites.map(({ why }) => why.split(":")[0]);

test("each role, spelled out, is named", () => {
    assert.deepEqual(said('<span class="size-1.5 shrink-0 rounded-full bg-success" />'), ["a dot"]);
    assert.deepEqual(said('<span class="h-2 w-2 rounded-full bg-danger" />'), ["a dot"]);
    assert.deepEqual(said('<span class="grid size-6 place-items-center rounded-full bg-content/8" />'), ["a disc behind a mark"]);
    assert.deepEqual(said('<button class="flex w-full items-center rounded-md px-2 text-left hover:bg-overlay" />'), ["a row of a menu or a list of picks"]);
    assert.deepEqual(said('<a class="text-link hover:underline" />'), ["a link among words"]);
    assert.deepEqual(said('<button class="text-muted transition-colors hover:text-content" />'), ["a word that acts"]);
    assert.deepEqual(said('<div class="absolute rounded-lg border bg-card shadow-xl" />'), ["a panel that floats"]);
    assert.deepEqual(said('<section class="rounded-xl bg-card p-4 shadow-sm" />'), ["a card"]);
    assert.deepEqual(said('<div class="h-1.5 overflow-hidden rounded-full bg-content/10" />'), ["a bar that fills"]);
    assert.deepEqual(said('<input v-model="on" type="checkbox" />'), ["a tick box"]);
    assert.deepEqual(said('<input :checked="on" type="radio" />'), ["one answer of a few"]);
});

test("a wash at a strength of its own is one wherever the literal stands", () => {
    assert.deepEqual(said("<div :class=\"on ? `ui-row-select-on` : `hover:bg-content/5`\" />"), ["the pointer's wash at a strength of its own"]);
    assert.deepEqual(saidIn("export const ROW = `flex px-2 group-hover/row:bg-overlay/60`;"), ["the pointer's wash at a strength of its own"]);
});

test("the kit's own names, and what only shares a word with a role, are not", () => {
    assert.deepEqual(said('<span :class="ui.dot({ tone: `success` })" class="ml-1" />'), []);
    assert.deepEqual(said('<div class="ui-panel absolute p-2" />'), []);
    assert.deepEqual(said('<div class="ui-glass flex w-full rounded-xl text-left hover:bg-overlay" />'), []);
    assert.deepEqual(said('<img class="size-8 rounded-full object-cover" />'), []);
    assert.deepEqual(said('<input class="focus:bg-content/5" type="text" />'), []);
    assert.deepEqual(said("<!-- `size-1.5 rounded-full bg-success` was the dot here -->\n<p>rounded-full</p>"), []);
});

test("a literal the walk pairs wrongly costs its own line alone", () => {
    assert.deepEqual(said("<p :class=\"`a ${on ? `b` : `c`} d`\" />\n<span class=\"size-1.5 rounded-full bg-success\" />"), ["a dot"]);
});

test("a picture of a control is not judged, and an exception says why above its tag", () => {
    assert.equal(rule.subjects("_editor/web/src/features/sandbox/roles/RolesExplainer.vue"), false);
    assert.equal(rule.subjects(PATH), true);
    assert.deepEqual(said('<!-- allow(drawn-roles): the far pointer -->\n<div\n    v-if="on"\n    class="size-2.5 rounded-full bg-black/70"\n/>'), []);
});
