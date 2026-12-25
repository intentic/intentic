import { errnoCode, exitCodeOf, isFetchNetworkFailure, isMissing, networkCodeOf, stderrOf, stdoutOf, undefinedIfMissing } from "./errors.js";

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

test(`errnoCode and isMissing read a string code, and only ENOENT and ENOTDIR as missing`, () => {
    expect([errnoCode(errno(`EACCES`)), errnoCode({ code: 404 }), errnoCode(`ENOENT`), errnoCode(undefined)]).toEqual([`EACCES`, undefined, undefined, undefined]);
    expect([errno(`ENOENT`), errno(`ENOTDIR`), errno(`EACCES`), new TypeError(`x is undefined`)].map(isMissing)).toEqual([true, true, false, false]);
});

test(`undefinedIfMissing answers undefined for a missing path and rethrows every other failure unchanged`, () => {
    expect(undefinedIfMissing(errno(`ENOENT`))).toBeUndefined();
    const denied = errno(`EACCES`);
    expect(() => undefinedIfMissing(denied)).toThrow(denied);
});

test(`a failed command's exit and output are read off its rejection, and nothing else is`, () => {
    const conflicted = Object.assign(new Error(`Command failed: git merge-tree`), { code: 1, stdout: `4b825dc\0a.ts\0`, stderr: `fatal` });
    expect([exitCodeOf(conflicted), stdoutOf(conflicted), stderrOf(conflicted)]).toEqual([1, `4b825dc\0a.ts\0`, `fatal`]);
    expect([stdoutOf({ stdout: Buffer.from(`bytes`) }), stderrOf(new Error(`plain`)), stderrOf(`fatal: text`)]).toEqual([undefined, undefined, undefined]);
    // A spawn failure's string code is an errno, and a DOMException's number is its legacy code: neither is an exit.
    expect([exitCodeOf(errno(`ENOENT`)), exitCodeOf(new DOMException(`timed out`, `TimeoutError`))]).toEqual([undefined, undefined]);
});

// The shapes are the two runtimes' own (errors.integration.test.ts has them thrown for real): Bun puts the errno on the
// TypeError, Node's undici on its cause, an AggregateError there for a multi-address host.
const under = (cause: unknown): TypeError => new TypeError(`fetch failed`, { cause });

test.each([
    [`Bun`, Object.assign(new TypeError(`ECONNREFUSED: Unable to connect.`), { code: `ECONNREFUSED` }), `ECONNREFUSED`],
    [`Node`, under(errno(`ECONNREFUSED`)), `ECONNREFUSED`],
    [`Node, every address refused`, under(new AggregateError([errno(`ENETUNREACH`)])), `ENETUNREACH`],
    // Node's own refusal of a blocked port carries a cause with no code.
    [`Node, a blocked port`, under(new Error(`bad port`)), undefined],
])(`a refused fetch under %s reads as a network failure with its code`, (_runtime, error, code) => {
    expect(isFetchNetworkFailure(error)).toBe(true);
    expect(networkCodeOf(error)).toBe(code);
});

test.each([
    [`a malformed request`, Object.assign(new TypeError(`fetch() URL is invalid`), { code: `ERR_INVALID_URL` })],
    [`a malformed request under Node`, under(Object.assign(new TypeError(`Invalid URL`), { code: `ERR_INVALID_URL` }))],
    [`an abort`, new DOMException(`aborted`, `AbortError`)],
    [`a deadline`, new DOMException(`timed out`, `TimeoutError`)],
    [`a bug`, new TypeError(`Cannot read properties of undefined (reading 'json')`)],
    [`the sentence alone`, new TypeError(`fetch failed`)],
    [`an errno outside a fetch`, errno(`ECONNREFUSED`)],
])(`%s is not a network failure`, (_what, error) => {
    expect(isFetchNetworkFailure(error)).toBe(false);
});

test(`a cause cycle ends the search for a code`, () => {
    const looped = new Error(`a`);
    Object.assign(looped, { cause: looped });
    expect(networkCodeOf(looped)).toBeUndefined();
});
