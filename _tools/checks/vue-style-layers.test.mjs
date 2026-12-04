// Pins what vue-style-layers reads as a cascade layer declared by a component: `@layer` in one of its <style> blocks,
// never the word in a comment, the template or a script.
import assert from "node:assert/strict";
import { test } from "node:test";
import { layersInStyles } from "./lib/style-layers.mjs";

test("a layer block or a layer order inside <style> is reported, by the file's line", () => {
    const component = [
        `<template><div class="card" /></template>`,
        `<style scoped>`,
        `@layer components {`,
        `    .card { padding: 1rem; }`,
        `}`,
        `</style>`,
        `<style>`,
        `@layer theme, base, components;`,
        `</style>`,
    ].join(`\n`);
    assert.deepEqual(layersInStyles(component), [3, 8]);
});

test("the word in a template comment, a CSS comment or a script string is left alone", () => {
    const component = [
        `<template>`,
        `    <!-- a utility class here beats code.css's \`@layer components\` -->`,
        `    <pre class="pr-3" />`,
        `</template>`,
        `<script setup lang="ts">`,
        `const sheet = \`<style>@layer base { a { color: red } }</style>\`;`,
        `</script>`,
        `<style scoped>`,
        `/* Unlayered on purpose: a rule in @layer components would lose to the utilities. */`,
        `pre { tab-size: 4; }`,
        `</style>`,
    ].join(`\n`);
    assert.deepEqual(layersInStyles(component), []);
});
