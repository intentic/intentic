// Pins what real-failures reads as a runtime failure faked by hand: a refused connection or a missing program in one
// runtime's words, or a hand-made ECONNREFUSED errno, and never the real one, an expectation of its shape, a failure no
// helper makes, or the words quoted in a comment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findSites } from "./lib/file-rules.mjs";
import { rules } from "./lib/test-rules.mjs";

const rule = rules.find((each) => each.id === `real-failures`);
const sitesOf = (text) => findSites(rule, `src/a.test.ts`, text).sites;
const lines = (text) => sitesOf(text).map(({ line }) => line);

test("a refused connection or a missing program in a runtime's words is a site, whichever constructor and quote", () => {
    const text = [
        'stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));',
        "const refused = new Error(`connect ECONNREFUSED 127.0.0.1:${port}`);",
        "throw new Error('ECONNREFUSED');",
        'const bun = TypeError("ECONNREFUSED: Unable to connect. Is the computer able to access the url?");',
        'throw Object.assign(new Error("spawn fileq ENOENT"), { code: "ENOENT" });',
        'const missing = new Error(`Executable not found in $PATH: "git"`);',
    ].join("\n");
    assert.deepEqual(lines(text), [1, 2, 3, 4, 5, 6]);
    const [fetchFailed, , , , spawn] = sitesOf(text);
    assert.match(fetchFailed.why, /new TypeError\("fetch failed"\).*refusedFetchError\(\) from @intentic\/testing\/real-failures/u);
    assert.match(spawn.why, /new Error\("spawn fileq ENOENT"\).*missingProgramError\(\)/u);
});

test("a hand-made ECONNREFUSED errno is a site where it is made: assigned onto an error, rejected or thrown", () => {
    const text = [
        'const bunRefused = Object.assign(new TypeError("boom"), { code: "ECONNREFUSED" });',
        "fetchMock.mockRejectedValue({ code: `ECONNREFUSED`, message: `nope` });",
        'const down = () => Promise.reject({ code: "ECONNREFUSED" });',
        "throw { code: 'ECONNREFUSED' };",
    ].join("\n");
    assert.deepEqual(lines(text), [1, 2, 3, 4]);
    assert.match(sitesOf(text)[0].why, /hand-made \{ code: "ECONNREFUSED" \}.*refusedFetchError\(\)/u);
});

test("the runtime's own failure, an expectation of its shape, other failures and quoted words are not sites", () => {
    const text = [
        'import { missingProgramError, refusedFetchError } from "@intentic/testing/real-failures";',
        "const refused = await refusedFetchError();",
        'const missing = await missingProgramError("intentic-no-such-git");',
        'expect(await underNode()).toEqual({ failure: true, code: "ECONNREFUSED", invalid: false });',
        'await expect(spool.dispatch(message())).rejects.toThrow("ECONNREFUSED");',
        'await expect(stat(socket)).rejects.toMatchObject({ code: "ECONNREFUSED" });',
        'expect(jobVerdict(step, "FAIL src/api.test.ts\\n  Error: connect ECONNREFUSED 127.0.0.1:4317")).toEqual({ kind: "code" });',
        'const gone = Object.assign(new Error("no such file"), { code: "ENOENT" });',
        'const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });',
        'const aggregate = new AggregateError([], "fetch failed");',
        '// a hand-written new TypeError("fetch failed") is Node\'s sentence',
        '/* throw new Error("spawn git ENOENT") */',
    ].join("\n");
    assert.deepEqual(lines(text), []);
});

test("a fixture that says where it was captured is excused, on its line or in the comment block above it, and only with a reason", () => {
    const site = 'const nodeRefused = new TypeError("fetch failed", { cause: errno("ECONNREFUSED") });';
    assert.deepEqual(lines(`${site} // allow(real-failures): Node's shape, thrown for real in errors.integration.test.ts`), []);
    assert.deepEqual(lines(`// allow(real-failures): Node's shape on Bun, thrown for real in errors.integration.test.ts\n${site}`), []);
    assert.deepEqual(lines(`// allow(real-failures):\n${site}`), [2]);
});
