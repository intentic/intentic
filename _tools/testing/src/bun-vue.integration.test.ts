import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The cache directory is read when the module loads, so it is pointed somewhere throwaway before the import.
const scratch = mkdtempSync(join(tmpdir(), `bun-vue-test-`));
const cacheDir = join(scratch, `cache`);
process.env[`VUE_SFC_CACHE_DIR`] = cacheDir;
const { loadSfc } = await import(`./bun-vue.js`);

const component = (path: string, greeting: string): string => {
    writeFileSync(
        path,
        `<script setup lang="ts">\nconst greeting = ${JSON.stringify(greeting)};\n</script>\n<template><p>{{ greeting }}</p></template>\n`,
    );
    return path;
};

const entries = (): string[] => readdirSync(cacheDir).filter((name) => name.endsWith(`.js`));

afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
});

test("a component compiles once, and again under other bytes or another path, since the scope id is the path's", () => {
    const path = component(join(scratch, `Hello.vue`), `before`);
    const compiled = loadSfc(path);
    expect(loadSfc(path)).toBe(compiled);
    expect(entries()).toHaveLength(1);
    component(path, `after`);
    expect(loadSfc(path)).toContain(`after`);
    loadSfc(component(join(scratch, `Second.vue`), `after`));
    expect(entries()).toHaveLength(3);
});

test("a component that does not parse says which, and leaves nothing cached", () => {
    const path = join(scratch, `Broken.vue`);
    writeFileSync(path, `<template><p></template>`);
    const counted = entries().length;
    expect(() => loadSfc(path)).toThrow(`Broken.vue`);
    expect(entries()).toHaveLength(counted);
});
