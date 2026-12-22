// Pins what unstubbed-home reads as a second door to `unstubbed`: a definition anywhere but @intentic/testing's index, or
// a re-export of it, and never an import and call of it, a lookalike name, or a re-export of something else.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules, UNSTUBBED_HOME } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `unstubbed-home`);
const lines = (path, text) => findSites(rule, path, text).sites.map(({ line }) => line);

test("a definition outside the home is a site, as a const, a let or a function", () => {
    const text = [
        "export const unstubbed = <T extends object>(seam: string, provided: Partial<T>): T => provided as T;",
        "let unstubbed: Stand = make();",
        "export function unstubbed<T>(seam: string): T {",
        "    return {} as T;",
        "}",
    ].join("\n");
    assert.deepEqual(lines(`_devices/local-files/src/testing.ts`, text), [1, 2, 3]);
    assert.deepEqual(lines(`_sandbox/sandbox/src/seams/fakes.ts`, "async function unstubbed() {}"), [1]);
    assert.equal(rule.subjects(UNSTUBBED_HOME), false);
    assert.equal(rule.subjects(`_devices/local-files/src/testing.ts`), true);
});

test("a re-export of it is a site, named, aliased, after an import, or as all of @intentic/testing", () => {
    const text = [
        'export { unstubbed } from "@intentic/testing";',
        'export { fake, unstubbed as seam } from "@intentic/testing";',
        'import { unstubbed } from "@intentic/testing";',
        "export { unstubbed };",
        'export * from "@intentic/testing";',
        'export * as testing from "@intentic/testing";',
    ].join("\n");
    assert.deepEqual(lines(`_sandbox/sandbox/src/guardrails/guardrails.testing.ts`, text), [1, 2, 4, 5, 6]);
});

test("importing and calling it, a lookalike name, another package's re-export and prose are not sites", () => {
    const text = [
        'import { unstubbed } from "@intentic/testing";',
        'export * from "@intentic/testing/bun";',
        'export { waitFor } from "@intentic/testing";',
        "const unstubbedCount = 1;",
        '// In-memory, not unstubbed: it sits on every turn\'s path.',
        'const office = unstubbed<LocalOffice>("office", { release: async () => undefined });',
        'expect(source).toContain("export const unstubbed = ");',
    ].join("\n");
    assert.deepEqual(lines(`_devices/local-files/src/testing.ts`, text), []);
});

test("a site that says why is excused, and only with a reason", () => {
    assert.deepEqual(lines(`src/a.testing.ts`, '// allow(unstubbed-home): a frozen copy for the migration suite\nexport { unstubbed } from "@intentic/testing";'), []);
    assert.deepEqual(lines(`src/a.testing.ts`, '// allow(unstubbed-home):\nexport { unstubbed } from "@intentic/testing";'), [2]);
});
