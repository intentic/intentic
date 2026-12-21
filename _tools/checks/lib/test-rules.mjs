// SIX TESTING RULES, held here and nowhere else: five read off a test file's code the moment it is written, and one off
// a package's manifest, about the script that runs its tests. Each entry is a door rule (lib/doors.mjs runs it:
// subjects, `find`, the `allow(<id>)` comment that excuses a site, a baseline where one is kept, the report), and its
// <id>.mjs only names it. The code rules read code, never prose: every finder works on the file with its comments and
// the insides of its literals blanked (lib/code-mask.mjs), so a suite quoting the very shape it is about is not a site,
// and reads a literal back from the file only where the masked code found its call.
import { closeOf, codeOf } from "./code-mask.mjs";
import { packages, TEST_FILE } from "./repo.mjs";

// This directory's own suites spell every shape the rules look for, and the `allow(<id>)` comments that excuse them.
const OWN = /^_tools\/checks\//u;
const isTest = (path) => TEST_FILE.test(path) && !OWN.test(path);

/* skip-if-requires: a test that needs something of the machine asks with `requires(condition, why)`
   (`@intentic/testing/requires`) and feeds its `runs` to the skip, never a bare condition. A requirement stands down
   locally with the reason in its title, `suites` counts it, and CI fails it, since CI provides the condition on purpose;
   a bare `skipIf(process.platform !== "linux")` skips there too, unseen. */

// The standing-down modifiers: `.skipIf(`/`.runIf(`/`.todoIf(` on anything, and Bun's `test.if(`/`describe.if(`.
const STAND_DOWN = /\.\s*(skipIf|runIf|todoIf)\s*\(|(?<![\w$.])(?:test|it|describe)(?:\s*\.\s*[\w$]+)*?\s*\.\s*(if)\s*\(/gu;
// One requirement's answer, negated or not: `raster.runs`, `!needs.ocr.runs`.
const REQUIREMENT = /!*\s*[\w$]+(?:\s*\??\.\s*[\w$]+)*?\s*\??\.\s*runs(?![\w$])/gu;

/** Whether a stand-down condition is built only from requirements' `runs`, joined by `||`, `&&`, `!` and parentheses. */
export const fromRequirements = (condition) => {
    // A formatter's trailing comma after a condition broken across lines is no part of it.
    let shape = condition.replace(REQUIREMENT, "R").replace(/\s+/gu, "").replace(/,$/u, "");
    for (let before; before !== shape; ) {
        before = shape;
        shape = shape.replace(/!+R/gu, "R").replace(/\(R\)/gu, "R").replace(/R(?:\|\||&&)R/gu, "R");
    }
    return shape === "R";
};

/** Every stand-down in `text` whose condition is not built from a requirement, as `{ index, why }`. */
const bareSkips = (text) => {
    if (!/If\s*\(|\.\s*if\s*\(/u.test(text)) {
        return [];
    }
    const code = codeOf(text);
    return [...code.matchAll(STAND_DOWN)].flatMap((match) => {
        const open = match.index + match[0].length - 1;
        const close = closeOf(code, open);
        const condition = code.slice(open + 1, close === -1 ? code.length : close);
        if (fromRequirements(condition)) {
            return [];
        }
        // Said as written: the masked condition has its strings blanked.
        const written = text.slice(open + 1, open + 1 + condition.length).trim().replace(/\s+/gu, " ");
        return [{ index: match.index, why: `a bare .${match[1] ?? match[2]}(${written.slice(0, 80)}) skips unseen on CI; ask with requires(condition, why)` }];
    });
};

/* test-dynamic-import: a module loaded inside a test's or a hook's callback compiles inside that test's timeout, and
   costs ~10x more on a busy runner than an idle one. Import statically, or at module scope (a module that must see a
   `jest.mock` is imported dynamically after it, at module scope); a singleton the test resets is re-evaluated with
   `freshImport` (`@intentic/testing/bun`). A `describe` callback runs at collection, outside any test, and is not one. */

// A callback-taking call charged to a test's clock: the test itself (`it.each(table)(…)`, `test.concurrent(…)`) or a hook.
const TIMED_CALL = /(?<![\w$.])(test|it|beforeEach|beforeAll|afterEach|afterAll)(?:\s*\.\s*[\w$]+)*\s*\(/gu;
const DYNAMIC_IMPORT = /(?<![\w$.])await\s+import\s*\(/gu;

// The first offset at or after `at` that is not blank.
const nextToken = (code, at) => {
    let next = at;
    while (next < code.length && /\s/u.test(code[next])) {
        next += 1;
    }
    return next;
};

// The spans of every timed call in masked `code`, `{ from, to, callee }`: from its name past its last chained call
// (`it.each(table)("…", fn)` holds both groups).
const timedSpans = (code) =>
    [...code.matchAll(TIMED_CALL)].flatMap((match) => {
        let close = closeOf(code, match.index + match[0].length - 1);
        while (close !== -1 && code[nextToken(code, close + 1)] === "(") {
            close = closeOf(code, nextToken(code, close + 1));
        }
        return close === -1 ? [] : [{ from: match.index, to: close, callee: match[1] }];
    });

/** Every `await import(` inside a test's or a hook's callback in `text`, as `{ index, why }`. */
const inTestImports = (text) => {
    if (!text.includes("import")) {
        return [];
    }
    const code = codeOf(text);
    const imports = [...code.matchAll(DYNAMIC_IMPORT)];
    if (imports.length === 0) {
        return [];
    }
    const spans = timedSpans(code);
    return imports.flatMap((match) => {
        const inside = spans.find(({ from, to }) => match.index > from && match.index < to);
        return inside === undefined ? [] : [{ index: match.index, why: `await import() inside ${inside.callee}(): module loading is charged to the test's timeout` }];
    });
};

/* unstubbed-home: `unstubbed` is defined once, in `@intentic/testing` (_tools/testing/src/index.ts). Two earlier copies
   drifted apart. A re-export is a second door that drifts the same way, refused wherever it stands: a package's
   `testing.ts` is where one would turn up. */

export const UNSTUBBED_HOME = "_tools/testing/src/index.ts";
const CODE = /\.[cm]?[jt]sx?$/u;
const DEFINITION = /(?<![\w$.])(?:function\s*\*?\s*unstubbed|(?:const|let|var)\s+unstubbed)(?![\w$])/gu;
// `export { unstubbed }`, `export { unstubbed as seam } from "…"`, `export default unstubbed`.
const NAMED_EXPORT = /(?<![\w$.])export\s+(?:type\s+)?\{([^}]*)\}|(?<![\w$.])export\s+default\s+unstubbed(?![\w$])/gu;
// `export * from "…"` and `export * as name from "…"`, its quote captured so the specifier is read off the file.
const STAR_EXPORT = /(?<![\w$.])export\s*\*\s*(?:as\s+[\w$]+\s+)?from\s*(["'])/gu;

/** Every definition of `unstubbed` outside its home in `text`, and every re-export of it, as `{ index, why }`. */
const unstubbedCopies = (path, text) => {
    if (path === UNSTUBBED_HOME || !text.includes("unstubbed")) {
        return [];
    }
    const code = codeOf(text);
    const defined = [...code.matchAll(DEFINITION)].map((match) => ({ index: match.index, why: `a second definition of unstubbed: import it from @intentic/testing` }));
    const named = [...code.matchAll(NAMED_EXPORT)]
        .filter((match) => match[1] === undefined || /(?<![\w$])unstubbed(?![\w$])/u.test(match[1]))
        .map((match) => ({ index: match.index, why: `re-exports unstubbed: import it from @intentic/testing where it is used` }));
    const star = [...code.matchAll(STAR_EXPORT)]
        .filter((match) => {
            const open = match.index + match[0].length;
            return text.slice(open, code.indexOf(match[1], open)) === "@intentic/testing";
        })
        .map((match) => ({ index: match.index, why: `re-exports all of @intentic/testing, unstubbed with it: import it from there where it is used` }));
    return [...defined, ...named, ...star];
};

/* editor-module-mock: new editor code takes its seams as arguments, or injects them through an InjectionKey with the
   real module as the default, and its suite hands the one fake through `inSetup(use, { provides })`
   (_editor/web/src/testing/inSetup.ts). A `jest.mock` of the app's own module by path replaces it for the whole file,
   hangs on import order (it is not hoisted), and silently stops mocking once the module moves, since Bun accepts a path
   that resolves to nothing. Third-party modules and browser globals keep `jest.mock`. */

const EDITOR_TESTS = /^_editor\/web\/src\/.*\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const MODULE_MOCK = /(?<![\w$.])(jest\.(?:mock|doMock)|mock\.module)\s*\(\s*(["'`])/gu;
// The app's own modules: a relative path, or the `@/` alias for its src.
const APP_MODULE = /^(?:\.\.?(?:\/|$)|@\/)/u;

/** Every module mock in `text` that replaces one of the app's own modules by path, as `{ index, why }`. */
const appModuleMocks = (text) => {
    if (!/mock/iu.test(text)) {
        return [];
    }
    const code = codeOf(text);
    return [...code.matchAll(MODULE_MOCK)].flatMap((match) => {
        const open = match.index + match[0].length;
        const specifier = text.slice(open, code.indexOf(match[2], open));
        return APP_MODULE.test(specifier) ? [{ index: match.index, why: `${match[1]}("${specifier}") replaces an app module by path: hand the code its seam instead` }] : [];
    });
};

/* real-failures: a test that fakes a refused connection or a missing program takes the running runtime's own failure,
   refusedFetchError() or missingProgramError() (`@intentic/testing/real-failures`), never one written by hand. Node's
   fetch says `fetch failed` and hangs the errno on its cause; Bun's says `Unable to connect` and hangs it on the error;
   the suites run on Bun while the daemon runs on Node. So a classifier fed `new TypeError("fetch failed")` or a
   hand-made `{ code: "ECONNREFUSED" }` is tested on one runtime's shape and keeps passing when production meets the
   other. A fixture that has to stay hand-written says where it was captured. Only the failures a helper there makes are
   read: an fs ENOENT, a timeout or a reset has none yet. */

// A failure's constructor with a quoted message, `new` or not; AggregateError and the like are left to their parts.
const FAILURE_CALL = /(?<![\w$.])(?:new\s+)?(?:Type)?Error\s*\(\s*(["'`])/gu;
// What each runtime says, and the helper that makes the runtime say it.
const RUNTIME_WORDS = [
    { words: /\bfetch failed\b/u, failure: `a refused connection`, helper: `refusedFetchError()` },
    { words: /Unable to connect\. Is the computer able to access the url/u, failure: `a refused connection`, helper: `refusedFetchError()` },
    { words: /\bECONNREFUSED\b/u, failure: `a refused connection`, helper: `refusedFetchError()` },
    { words: /\bspawn \S+ ENOENT\b/u, failure: `a missing program`, helper: `missingProgramError()` },
    { words: /Executable not found in \$PATH/u, failure: `a missing program`, helper: `missingProgramError()` },
];
const ANY_RUNTIME_WORDS = /fetch failed|ECONNREFUSED|Unable to connect|ENOENT|Executable not found/u;
// An errno set by hand: the `code:` of an object handed to Object.assign, or rejected or thrown as it stands. An
// expectation's `{ code: "ECONNREFUSED" }` asserts the shape rather than making it, and is not one.
const ERRNO_KEY = /(?<![\w$.])code\s*:\s*(["'`])/gu;
const MAKES_FAILURE = /(?<![\w$.])Object\s*\.\s*assign\s*\(|\b(?:reject|mockRejectedValue(?:Once)?)\s*\(\s*(?=\{)|(?<![\w$.])throw\s+(?=\{)/gu;

// `text` cut to `length` characters, marked where it was cut.
const clipped = (text, length) => (text.length > length ? `${text.slice(0, length)}…` : text);

// The text of the literal whose opening quote (`quote`) ends at `open` in masked `code`, read back from `text`.
const literalAt = (text, code, open, quote) => text.slice(open, code.indexOf(quote, open));

// The spans of masked `code` a failure is made in: an Object.assign call's arguments, or an object rejected or thrown.
const failureSpans = (code) =>
    [...code.matchAll(MAKES_FAILURE)].flatMap((match) => {
        const open = match.index + match[0].length - (code[match.index + match[0].length - 1] === `(` ? 1 : 0);
        const close = closeOf(code, open);
        return close === -1 ? [] : [{ from: open, to: close }];
    });

/** Every refused connection or missing program `text` fakes by hand, as `{ index, why }`. */
const handWrittenFailures = (text) => {
    if (!ANY_RUNTIME_WORDS.test(text)) {
        return [];
    }
    const code = codeOf(text);
    const sentences = [...code.matchAll(FAILURE_CALL)].flatMap((match) => {
        const message = literalAt(text, code, match.index + match[0].length, match[1]);
        const said = RUNTIME_WORDS.find(({ words }) => words.test(message));
        const call = match[0].slice(0, match[0].indexOf(`(`)).replace(/\s+/gu, ` `);
        return said === undefined
            ? []
            : [{ index: match.index, why: `${call}("${clipped(message, 60)}") fakes ${said.failure} in words written by hand: take ${said.helper} from @intentic/testing/real-failures, which the running runtime throws, so the code meets the shape production meets on Node and Bun alike` }];
    });
    const spans = failureSpans(code);
    const errnos = [...code.matchAll(ERRNO_KEY)]
        .filter((match) => literalAt(text, code, match.index + match[0].length, match[1]) === `ECONNREFUSED` && spans.some(({ from, to }) => match.index > from && match.index < to))
        .map((match) => ({ index: match.index, why: `a hand-made { code: "ECONNREFUSED" } fakes a refused connection in one runtime's shape (Bun hangs the errno on the error, Node's fetch on its cause): take refusedFetchError() from @intentic/testing/real-failures, which the running runtime throws` }));
    return [...sentences, ...errnos];
};

/* suites-script: a package's `test` script runs `suites` (@intentic/testing's bin): it runs the unit suites under a
   hang detector and the integration ones with room, through the package's bunfig.toml preload, keeps the manual evals
   out, and counts the requirements that stood down. A bare `bun test` does none of it, and a requirement stands down
   there unseen. A manifest takes no comment, so a package that runs its tests another way says why in OWN_RUNNERS. */

/** The packages whose `test` script runs no `suites`, by directory, each with its reason. */
export const OWN_RUNNERS = {
    "_tools/testing": `suites' own home runs it by path (node ./bin/suites.mjs): a package's bin is linked into its dependents, never into itself`,
};
const MANIFEST = `/package.json`;
const MANIFESTS = new Set(packages.map(({ name }) => `${name}${MANIFEST}`));
const RUNS_SUITES = /(?:^|[\s;&|(])suites(?:\s|$)/u;

/** The `test` script of the manifest at `path` when it runs no `suites` and OWN_RUNNERS does not say why, as `{ index, why }`. */
const suitesBypass = (path, text) => {
    const script = JSON.parse(text).scripts?.test;
    if (script === undefined || RUNS_SUITES.test(script) || Object.hasOwn(OWN_RUNNERS, path.slice(0, -MANIFEST.length))) {
        return [];
    }
    const scripts = /"scripts"\s*:\s*\{/u.exec(text);
    const key = /"test"\s*:/u.exec(text.slice(scripts?.index ?? 0));
    return [
        {
            index: (scripts?.index ?? 0) + (key?.index ?? 0),
            why: `"test": "${clipped(script, 100)}" runs no suites: run the tests through suites from @intentic/testing, which budgets unit and integration suites apart, preloads the package's bunfig and counts what stood down`,
        },
    ];
};

const TEST_RULES = {
    "skip-if-requires": {
        roots: [],
        subjects: isTest,
        ratchet: true,
        comments: `none`,
        find: (code, path, text) => bareSkips(text),
        sort: true,
        report: {
            heading: `a test that stands down on a bare condition: use requires(condition, why) from @intentic/testing/requires and pass !<it>.runs to the skip (it stands down with the reason in its title locally and fails on CI, which provides the condition on purpose), or say at the site why it must stay with \`// allow(skip-if-requires): <reason>\``,
            baseline: (key, count, allowed) => [`${key}: ${count} bare stand-down(s), the baseline (_tools/checks/baselines/skip-if-requires.json) allows ${allowed}`],
            vouched: ({ files, standing }) => `${files} test files read: every new stand-down asks through requires() (${standing} standing, held by the baseline)`,
        },
    },
    "test-dynamic-import": {
        roots: [],
        subjects: isTest,
        ratchet: true,
        comments: `none`,
        find: (code, path, text) => inTestImports(text),
        sort: true,
        report: {
            heading: `a module loaded inside a test or a hook, which charges its loading to the test's timeout: import it statically or at module scope (freshImport from @intentic/testing/bun for a singleton the test resets), or say at the site why it must stay with \`// allow(test-dynamic-import): <reason>\``,
            baseline: (key, count, allowed) => [`${key}: ${count} in-test import(s), the baseline (_tools/checks/baselines/test-dynamic-import.json) allows ${allowed}`],
            vouched: ({ files, standing }) => `${files} test files read: no new import inside a test or a hook (${standing} standing, held by the baseline)`,
        },
    },
    "unstubbed-home": {
        roots: [],
        subjects: (path) => CODE.test(path) && path !== UNSTUBBED_HOME && !OWN.test(path),
        comments: `none`,
        find: (code, path, text) => unstubbedCopies(path, text),
        sort: true,
        report: {
            heading: `unstubbed defined or re-exported outside its one home (${UNSTUBBED_HOME}, exported as @intentic/testing): import it from @intentic/testing where it is used, or say at the site why with \`// allow(unstubbed-home): <reason>\``,
            vouched: ({ files }) => `${files} source files read: unstubbed has one definition, in @intentic/testing, and no package re-exports it`,
        },
    },
    "editor-module-mock": {
        roots: [`_editor/web/src`],
        subjects: (path) => EDITOR_TESTS.test(path),
        ratchet: true,
        comments: `none`,
        find: (code, path, text) => appModuleMocks(text),
        sort: true,
        report: {
            heading: `an editor suite replacing the app's own module by path: hand the composable its seam (an argument, or an InjectionKey with the real module as default) and run it with inSetup(use, { provides: [provided(KEY, fake)] }) from _editor/web/src/testing/inSetup.ts; jest.mock stays for third-party modules and browser globals. Or say at the site why with \`// allow(editor-module-mock): <reason>\``,
            baseline: (key, count, allowed) => [`${key}: ${count} app-module mock(s), the baseline (_tools/checks/baselines/editor-module-mock.json) allows ${allowed}`],
            vouched: ({ files, standing }) => `${files} editor test files read: no new jest.mock of an app module (${standing} standing, held by the baseline)`,
        },
    },
    "real-failures": {
        roots: [],
        subjects: isTest,
        ratchet: true,
        comments: `none`,
        find: (code, path, text) => handWrittenFailures(text),
        sort: true,
        report: {
            heading: `a test that fakes a refused connection or a missing program by hand, in one runtime's words or shape: take refusedFetchError() or missingProgramError() from @intentic/testing/real-failures, which the running runtime throws, so the code under test meets the shape production meets on Node and Bun alike; a fixture that must stay hand-written says where it was captured with \`// allow(real-failures): <reason>\``,
            baseline: (key, count, allowed) => [`${key}: ${count} hand-written failure(s), the baseline (_tools/checks/baselines/real-failures.json) allows ${allowed}`],
            vouched: ({ files, standing }) => `${files} test files read: no new hand-written refused connection or missing program (${standing} standing, held by the baseline)`,
        },
    },
    "suites-script": {
        roots: [],
        subjects: (path) => MANIFESTS.has(path),
        ratchet: true,
        // A manifest holds no comment to excuse a site with: OWN_RUNNERS says why instead.
        allow: false,
        comments: `none`,
        find: (code, path, text) => suitesBypass(path, text),
        report: {
            heading: `a package's test script that runs no suites: run its tests through suites from @intentic/testing (unit and integration suites budgeted apart, its bunfig preloaded, evals kept out, stood-down requirements counted), or name the package in OWN_RUNNERS (_tools/checks/lib/test-rules.mjs) with the reason it runs them another way`,
            baseline: (key, count, allowed) => [`${key}: its test script runs no suites, the baseline (_tools/checks/baselines/suites-script.json) allows ${allowed}`],
            vouched: ({ files, standing }) => `${files} package manifests read: every test script runs suites or says in OWN_RUNNERS why not (${standing} standing, held by the baseline)`,
        },
    },
};

/** The test rule `id`, ready for lib/doors.mjs's `runDoorRule` and `findSites`. */
export const testRule = (id) => ({ allow: id, ...TEST_RULES[id], id });
