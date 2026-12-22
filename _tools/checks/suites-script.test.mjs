// Pins what suites-script reads as a test script that runs no suites: any `test` script in which `suites` is not a
// command, and never one that runs it among other steps, a manifest with no test script, or a package OWN_RUNNERS names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { OWN_RUNNERS, rules } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `suites-script`);
const manifest = (scripts) => `${JSON.stringify({ name: "@intentic/x", private: true, scripts }, null, 4)}\n`;
const sitesOf = (scripts, path = `_tools/x/package.json`) => findSites(rule, path, manifest(scripts)).sites;

test("a test script that runs bun test, or names suites only as a path or a word inside another, is a site on its line", () => {
    const [bare] = sitesOf({ build: "tsc", test: "bun test src/lib" });
    assert.equal(bare.line, 6);
    assert.match(bare.why, /"test": "bun test src\/lib" runs no suites: run the tests through suites from @intentic\/testing/u);
    assert.equal(sitesOf({ test: "node scripts/check.mjs && bun test" }).length, 1);
    assert.equal(sitesOf({ test: "node ./bin/suites.mjs" }).length, 1);
    assert.equal(sitesOf({ test: "test-suites --all" }).length, 1);
});

test("a test script that runs suites, alone, with flags or after other steps, and a manifest with none, are not sites", () => {
    assert.deepEqual(sitesOf({ test: "suites" }), []);
    assert.deepEqual(sitesOf({ test: "suites --worker-gib=2" }), []);
    assert.deepEqual(sitesOf({ test: "node scripts/check-desk-palette.mjs && suites" }), []);
    assert.deepEqual(sitesOf({ typecheck: "bun check" }), []);
    assert.deepEqual(findSites(rule, `_tools/x/package.json`, `{ "name": "@intentic/x" }\n`).sites, []);
});

test("a package OWN_RUNNERS names runs its tests its own way, and says why", () => {
    assert.deepEqual(sitesOf({ test: "node ./bin/suites.mjs" }, `_tools/testing/package.json`), []);
    for (const [name, why] of Object.entries(OWN_RUNNERS)) {
        assert.match(name, /^_[^/]+\/[^/]+$/u);
        assert.ok(why.length > 20, `${name} says why it runs its tests another way`);
    }
});

test("a manifest takes no comment, so a pragma-shaped string excuses nothing", () => {
    assert.equal(sitesOf({ test: "bun test", note: "// allow(suites-script): runs bun directly" }).length, 1);
});
