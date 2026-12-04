// Pins which `t(…)` calls the i18n-literals check reads as a label translated once, where it is defined: one at module
// scope or the top of a `<script setup>`, never one inside a function, an arrow, a getter or a computed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eagerTranslationsIn } from "./lib/eager-labels.mjs";
import { installedModule, packages } from "./lib/repo.mjs";

const vueHost = packages.find(({ pkg }) => pkg.dependencies?.vue !== undefined || pkg.devDependencies?.vue !== undefined);
const sfc = vueHost === undefined ? undefined : installedModule(vueHost.dir, "vue/compiler-sfc");
const ts = vueHost === undefined ? undefined : installedModule(vueHost.dir, "typescript");
const skip = sfc === undefined || ts === undefined ? "vue/compiler-sfc and typescript need node_modules" : false;

const lines = (source, path = "probe.ts") => eagerTranslationsIn({ sfc, ts }, source, path).map(({ line }) => line);

test("a module-scope table of translated labels is reported", { skip }, () => {
    const table = [
        `import { t } from "@intentic/ui/i18n";`,
        `export const LEVELS = [`,
        `    { id: "all", label: t("notify.all") },`,
        `    { id: "none", label: t("notify.none") },`,
        `];`,
        `const title = t("notify.title");`,
    ].join("\n");
    assert.deepEqual(lines(table), [3, 4, 6]);
});

test("a label built when it is read is left alone", { skip }, () => {
    const lazy = [
        `import { computed } from "vue";`,
        `import { t } from "@intentic/ui/i18n";`,
        `export const LEVELS = [{ id: "all", label: () => t("notify.all") }];`,
        `export const labelOf = (id: string) => t(\`notify.\${id}\`);`,
        `export function title() { return t("notify.title"); }`,
        `export const heading = computed(() => t("notify.heading"));`,
        `export const row = { get label() { return t("notify.row"); } };`,
        `const tick = (n: number) => n; tick(1);`,
    ].join("\n");
    assert.deepEqual(lines(lazy), []);
});

test("a component's plain <script> and the top of its <script setup> are read, by the file's lines; its functions are not", { skip }, () => {
    const component = [
        `<template><span>{{ label }}</span></template>`,
        `<script lang="ts">`,
        `const KINDS = [t("kind.file")];`,
        `</script>`,
        `<script setup lang="ts">`,
        `const label = t("kind.title");`,
        `const hint = computed(() => t("kind.hint"));`,
        `const onClick = () => say(t("kind.done"));`,
        `</script>`,
    ].join("\n");
    assert.deepEqual(lines(component, "Probe.vue"), [3, 6]);
});

test("a template's t() is the template's, not the script's", { skip }, () => {
    assert.deepEqual(
        lines(`<template><span>{{ t("kind.title") }}</span></template>\n<script setup lang="ts">\nconst n = 1;\n</script>`, "Probe.vue"),
        [],
    );
});
