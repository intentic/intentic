import { globMatcher, includeGlobs, includeMatcher } from "../search-globs.js";

// What a scope field's text searches, as VSCode's expandGlobalGlob emits it.
test.each<[string | undefined, readonly string[], readonly string[]]>([
    [undefined, [], []],
    [` , `, [], []],
    // The reported bug: a file name read as a folder name found nothing. Both forms come out, at any depth.
    [`package.json`, [`**/package.json`, `**/package.json/**`], []],
    [`docs/`, [`**/docs`, `**/docs/**`], []],
    [`src/db`, [`**/src/db`, `**/src/db/**`], []],
    [`./src/db`, [`./src/db`, `./src/db/**`], []],
    [`/src/db`, [`./src/db`, `./src/db/**`], []],
    [`.ts`, [`**/*.ts`, `**/*.ts/**`], []],
    [`src/**/*.vue`, [`**/src/**/*.vue`, `**/src/**/*.vue/**`], []],
    [`*.{ts,py}`, [`**/*.{ts,py}`, `**/*.{ts,py}/**`], []],
    [`f[a,b].ts`, [`**/f[a,b].ts`, `**/f[a,b].ts/**`], []],
    [`src, !*.test.ts`, [`**/src`, `**/src/**`], [`**/*.test.ts`, `**/*.test.ts/**`]],
    // Expanded, a lone "!" would have excluded everything.
    [`!`, [], []],
])("%p includes %j and excludes %j", (field, globs, notGlobs) => {
    expect(includeGlobs(field)).toEqual({ globs: [...globs], notGlobs: [...notGlobs] });
});

describe("globMatcher", () => {
    // Every construct, held against Bun.Glob itself: the desktop folder server matches with Bun.Glob, so any
    // disagreement here is two machines admitting different files for one pattern.
    const patterns = [
        `*.ts`, `**/*.ts`, `**/*.[!t]s`, `**/*.[^t]s`, `src/**`, `src/**/*.ts`, `a/**/b`, `a?c`, `[a-c]x`, `[!a]`, `[]]`,
        `*.{ts,js}`, `{a,{b,c}}/*`, `a/{b,c/**}`, `{**/x,y}`, `a**b`, `**`, `**/`, `**/**/x`, `{,a}b`, `\\*x`, `**.ts`, `a/**b`,
    ];
    const paths = [
        `a.ts`, `a.js`, `a/b.ts`, `a/b.js`, `.hidden.ts`, `.x/y.ts`, `src`, `src/a.ts`, `src/a/b.ts`, `a/b`, `a/x/b`, `abc`, `a/c`,
        `bx`, `dx`, `/`, `a`, `]`, `c/x`, `a/c/d`, `a/x`, `x`, `y`, `axxb`, `ax/xb`, `b`, `ab`, `*x`, `a/xb`, `a/c/xb`, `a/`, `a/b/`,
    ];
    for (const pattern of patterns) {
        test(`reads ${pattern} as Bun.Glob does`, () => {
            const glob = new Bun.Glob(pattern);
            const matches = globMatcher(pattern);
            expect(paths.filter((path) => matches(path))).toEqual(paths.filter((path) => glob.match(path)));
        });
    }

    test("an unclosed set or group is literal", () => {
        expect([globMatcher(`[ab`)(`[ab`), globMatcher(`{a,b`)(`{a,b`)]).toEqual([true, true]);
    });
});

test("a path is admitted by any include, refused by any exclude, and by neither when nothing is typed", () => {
    const paths = [`src/a.ts`, `src/a.test.ts`, `lib/src/b.ts`, `docs/c.md`];
    expect(paths.filter(includeMatcher(`src, !*.test.ts`))).toEqual([`src/a.ts`, `lib/src/b.ts`]);
    expect(paths.filter(includeMatcher(`./src`))).toEqual([`src/a.ts`, `src/a.test.ts`]);
    expect(paths.filter(includeMatcher(undefined))).toEqual(paths);
});
