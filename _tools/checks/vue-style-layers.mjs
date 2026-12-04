#!/usr/bin/env node
// No `@layer` inside a single-file component's `<style>` block (why: lib/style-layers.mjs). A component's own CSS stays
// unlayered; layered rules belong in the app's global stylesheets, where the order of every layer is set once. A site that is
// right to declare one says why with `/* allow(vue-style-layers): <reason> */`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowedAt } from "./lib/allow.mjs";
import { finish } from "./lib/report.mjs";
import { root, subjectFiles } from "./lib/repo.mjs";
import { layersInStyles } from "./lib/style-layers.mjs";

const components = subjectFiles(`*.vue`);
const findings = [];
for (const path of components) {
    const source = readFileSync(join(root, path), `utf8`);
    if (!source.includes(`@layer`)) {
        continue;
    }
    const lines = source.split(`\n`);
    findings.push(
        ...layersInStyles(source)
            .filter((line) => !allowedAt(lines, line, `vue-style-layers`))
            .map((line) => `${path}:${line}`),
    );
}

finish(
    [
        [
            `\`@layer\` inside a component's <style>: unlayered CSS is what beats Tailwind's layered utilities, and a layer declared from one component reorders the cascade the whole app shares, so leave the component's CSS unlayered and keep layered rules in the global stylesheets`,
            findings,
        ],
    ],
    [`${components.length} single-file components: none declares a cascade layer in its <style>`],
);
