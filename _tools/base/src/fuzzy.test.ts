import { array, assert, constantFrom, nat, property, stringMatching, tuple, uniqueArray } from "fast-check";
import { fuzzyRanker, fuzzyScore, rankByFuzzy, topByFuzzy } from "./fuzzy.js";

// Files in the order the queries must put them. From VS Code's own quick-open ranking cases (`compareFilesByScore` in
// src/vs/base/test/common/fuzzyScorer.test.ts, Copyright (c) Microsoft Corporation, MIT License), one per rule; its
// two exact-case preferences are left out, since this scorer ignores case but for camelCase humps.
test.each<[rule: string, queries: readonly string[], files: readonly string[]]>([
    ["a shorter path", ["co/te"], ["config/test.js", "config/test/t1.js", "config/test/t2.js"]],
    ["a hit in the name over one in its folders", ["partsquick"], ["parts/quickopen/quickopen.ts", "parts/quick/arrow-left-dark.svg"]],
    ["camelCase humps", ["npe", "NPE"], ["config/test/NullPointerException.java", "config/test/nopointerexception.java"]],
    ["compact humps", ["AH"], ["config/test/openthisisnotsorelevantforthequeryAnyHand.js", "config/test/openthisAnythingHandler.js"]],
    ["compact letters in the name", ["xp"], ["config/test/exampleasdaasd.ts", "config/test/examasdaple.js"]],
    ["compact letters in a folder", ["xp"], ["config/test/exampleasdaasd/file.ts", "config/test/examasdaple/file.js"]],
    ["compact letters across both", ["exfile"], ["config/24234243244/example/file.js", "config/example/thisfile.ts"]],
    ["an aligned run across a slash", ["un1/index.js"], ["lib/model/modules/un1/index.js"]],
    ["word starts over scattered letters", ["djancosig"], ["django/core/signals.py", "django/contrib/sites/locale/ga/LC_MESSAGES/django.mo"]],
    [
        "folder and name glued together",
        ["protectedconfig.php"],
        ["adsys/protected/config.php", "duowanVideo/wap/protected/config.php", "adsys/protected/framework/smarty/sysplugins/smarty_internal_config.php"],
    ],
    ["the query's words over a longer name", ["gradientmain"], ["cmd/gradient/main.go", "pkg/search/gradient/testdata/constraint_attrMatchString.yml"]],
    ["consecutive over scattered word starts", ["abc"], ["abc.txt", "alpha-beta-cappa.txt"]],
    ["consecutive mid-word", ["async"], ["IAsynchronousTask.java", "AssymblyInfo.cs"]],
    ["terms or their run", ["foo bar", "foobar"], ["app/emails/foo.bar.js", "app/emails/other-footer.other-bar.js"]],
    ["the name's start", ["color js", "colorjs"], ["app/constants/color.js", "app/components/model/input/pick-avatar-color.js"]],
    [
        "terms in any order",
        ["workbench.ts browser", "browser workbench.ts", "workbench browser"],
        ["src/vs/workbench/browser/workbench.ts", "src/vs/workbench/services/host/browser/browserHostService.ts"],
    ],
    ["the term covering more of the name", ["window node"], ["src/vs/workbench/electron-node/window.ts", "src/vs/workbench/node/actions/windowActions.ts"]],
    ["a query with a slash", ["url/def"], ["djangosite/urls/default.py", "djangosite/ufrela/def.py"]],
    ["comma-separated terms", ["m life, life m"], ["lifetime_job.h", "mesh_editor_lifetime_job.h"]],
    ["the name's start, a word's start, then mid-word", ["store"], ["src/store.ts", "src/session-store.ts", "src/sessionstore.ts"]],
    ["the name, however short the folders' path", ["widget"], ["src/components/widget.ts", "w/widget/a.ts"]],
    // A greedy walk takes the decoy `f` in `aaf`; the alignment on f-uzzy and p-aths wins.
    ["the best alignment, not the first", ["fp"], ["aaf/fuzzy-paths.ts", "affixups.ts"]],
])("prefers %s", (_rule, queries, files) => {
    for (const query of queries) {
        for (const arrived of [files, files.toReversed()]) {
            expect([query, rankByFuzzy(query, arrived).map(({ path }) => path)]).toEqual([query, [...files]]);
        }
    }
});

test("every term must match, and an empty query matches nothing", () => {
    expect(fuzzyScore("smoke nope", "test/smoke/src/main.ts")).toBeUndefined();
    expect(fuzzyScore("  ", "notes.md")).toBeUndefined();
});

// Workspace-shaped paths, and a needle that is a genuine subsequence of its path, a substring among them, so the
// matching branches actually run.
const pathArb = tuple(array(stringMatching(/^[a-zA-Z0-9_-]{1,10}$/), { minLength: 1, maxLength: 5 }), constantFrom("", ".ts", ".md")).map(
    ([segments, extension]) => segments.join("/") + extension,
);
const matchingArb = pathArb.chain((path) =>
    uniqueArray(nat({ max: path.length - 1 }), { minLength: 1, maxLength: Math.min(8, path.length) }).map((indices) => ({
        needle: indices
            .toSorted((a, b) => a - b)
            .map((index) => path[index]!)
            .join(""),
        path,
    })),
);
const freeArb = tuple(stringMatching(/^[a-z0-9._/-]{1,12}$/), pathArb).map(([needle, path]) => ({ needle, path }));

test.each([
    ["free needles", freeArb],
    ["subsequences", matchingArb],
])("a term scores exactly when it is a case-insensitive subsequence, a contiguous one above every scattered one (%s)", (_label, arb) => {
    assert(
        property(arb, ({ needle, path }) => {
            const [term, haystack] = [needle.toLowerCase(), path.toLowerCase()];
            let matched = 0;
            for (const letter of haystack) {
                matched += letter === term[matched] ? 1 : 0;
            }
            const score = fuzzyScore(needle, path);
            expect(fuzzyScore(needle.toUpperCase(), path)).toBe(score);
            if (matched < term.length) {
                expect(score).toBeUndefined();
            } else if (haystack.includes(term)) {
                expect(score).toBeGreaterThanOrEqual(0.75);
            } else {
                expect(score).toBeGreaterThan(0);
                expect(score).toBeLessThanOrEqual(0.7);
            }
        }),
    );
});

// Contiguous hits that fill the cut, and scattered ones whose alignment a limited ranking works out only when they
// could still make it.
const MANY = Array.from({ length: 400 }, (_, index) => `pkg-${index % 7}/src/${["store", "stream", "sorted", "session-tree", "s-t-o-r-e"][index % 5]}/file${index}.ts`);

test.each([
    ["store", 10],
    ["stre", 10],
    ["sxt", 5],
    ["s t", 25],
    ["store file1", 3],
    ["sxt", 0],
])("a limited ranking of %j answers the full ranking's first %i, scores and all", (needle, limit) => {
    const full = rankByFuzzy(needle, MANY);
    expect(topByFuzzy(needle, MANY, limit)).toEqual({ ranked: full.slice(0, limit), matched: full.length });
});

test("a ranker answers every keystroke exactly as a fresh ranking would, through backspace, case and a new collection", () => {
    const rank = fuzzyRanker();
    for (const paths of [MANY, [...MANY, "store/file999.ts"]]) {
        for (const needle of ["s", "st", "sto", "s", "STORE", "store ", "store f", "store, fi", "x", "xs", " ", " s"]) {
            expect(rank(needle, paths)).toEqual(rankByFuzzy(needle, paths));
            expect(rank(needle, paths, 7)).toEqual(topByFuzzy(needle, paths, 7).ranked);
        }
    }
});
