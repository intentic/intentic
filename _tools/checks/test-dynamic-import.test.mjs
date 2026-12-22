// Pins what test-dynamic-import reads as a module loaded on a test's clock: an `await import(` inside the callback of a
// test or a hook, and never one at module scope (after a jest.mock, where it belongs), in a describe's callback or a
// helper, nor one quoted in a string.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `test-dynamic-import`);
const lines = (text) => findSites(rule, `src/a.test.ts`, text).sites.map(({ line }) => line);

test("an await import() inside a test's or a hook's callback is a site, however the call is chained", () => {
    const text = [
        'test("loads", async () => {',
        '    const { a } = await import("./a");',
        "});",
        "beforeEach(async () => {",
        '    config = await import("../config.js");',
        "});",
        'it.each([["x"], ["y"]])("reads %s", async (name) => {',
        '    const { read } = await import("./read");',
        "});",
        'test.concurrent("runs", async () => {',
        '    await (await import("node:fs/promises")).writeFile(path, "{");',
        "});",
        "afterAll(async () => {",
        '    await import("./teardown");',
        "});",
    ].join("\n");
    assert.deepEqual(lines(text), [2, 5, 8, 11, 14]);
    assert.match(findSites(rule, `src/a.test.ts`, text).sites[1].why, /inside beforeEach\(\)/u);
});

test("a dynamic import at module scope after a jest.mock is the pattern, and is not a site", () => {
    const text = [
        'jest.mock("./analytics", () => ({ track: jest.fn() }));',
        'const { track } = await import("./analytics");',
        'const { useThing } = await import("./useThing");',
        'test("tracks", () => {',
        "    useThing();",
        "    expect(track).toHaveBeenCalled();",
        "});",
    ].join("\n");
    assert.deepEqual(lines(text), []);
});

test("a describe's callback, a module-scope helper, a type, freshImport and a quoted import are not sites", () => {
    const text = [
        'describe("the store", () => {',
        "    const load = async () => {",
        '        const { store } = await import("./store");',
        "        return store;",
        "    };",
        '    test("resets", async () => {',
        '        const fresh = await freshImport<typeof import("./store")>("./store", import.meta.url);',
        '        expect(scan("await import(\\"./x\\")")).toEqual([]);',
        "        // await import(\"./y\") would compile cold here",
        "        expect(await load()).toBe(fresh.store);",
        "    });",
        "});",
    ].join("\n");
    assert.deepEqual(lines(text), []);
});

test("a site that says why is excused, on its line or in the comment block above it, and only with a reason", () => {
    const body = (comment) => ['test("probes", async () => {', ...comment, '    const playwright = await import("playwright");', "});"].join("\n");
    assert.deepEqual(lines(body(["    // allow(test-dynamic-import): probes whether the optional package is installed at all"])), []);
    assert.deepEqual(lines(body(["    // allow(test-dynamic-import):"])), [3]);
});
