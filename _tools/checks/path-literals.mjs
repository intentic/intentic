// No hand-spelled roots (`/work`, `.intentic`, etc., typed literally in hundreds of places) and no counting depth with
// `../..` from a file's own location, which resolves silently wrong when the file moves. Use
// `repoRoot()`/`packageRoot()` from @intentic/constants/node, or `_tools/scripts/lib/repo-root.sh` in shell.
// Allowed:
// a test's assertion lines (fixtures still go through the constants)
// `join(x, "..")` where x is computed — an operation, not a position claim
// files that cannot import (see MAY_SPELL_A_ROOT below)
// `homedir()`-based `.intentic`, a different directory from the workspace state dir

// Files allowed to spell a root literally, each for a reason about reach, not taste.
const MAY_SPELL_A_ROOT = new Set([
    `_tools/constants/src/index.ts`, // where the names are defined
    `_tools/constants/src/node.mjs`, // the walker itself
    `_tools/checks/path-literals.mjs`, // this file: the patterns below are the check
    `_tools/scripts/lib/repo-root.sh`, // the shell walker
    `_site/site/public/scripts/connect.sh`, // downloaded and run standalone
    `_site/site/public/scripts/recreate.sh`, // downloaded and run standalone
    `_sandbox/sandbox/bin/environment-nix-store.mjs`, // copied into /usr/local/bin beside environment-nix.mjs, no node_modules; runs from the entrypoint before the daemon
    // Copied into a user's project; must stay installable from npm with only its declared dependency.
    `_tools/extension-example/seed/src/notes.ts`,
]);

// Committed build output: the site ships a bundled copy already flagged at its source, so skip the duplicate.
const GENERATED = [
    `_site/site/public/`,
    `_site/site/dist/`,
    `_editor/web/public/ext-shims/`,
    `_sandbox/sandbox/operator-templates/`,
];

// A filesystem root spelled out; the trailing boundary excludes HTTP routes sharing the same prefix.
const SPELLED_ROOT = /(["'`])(\/work|\/history|\/opt\/intentic)(\/[^"'`${\n]*)?\1/;

// `/history/...` is also an HTTP route prefix (the snapshot API): recognized by the company it keeps, not the string
// shape, since pointing it at HISTORY_ROOT would let a volume rename silently move the API.
const ROUTE_CONTEXT = /oc\.route\(|\bpath:\s*["'`]\/|sandboxJson|sandboxRequest|app\.(get|post|put|patch|delete)\(|\bfetch\(|\.request\(/;
// The workspace state dir, except where the line is plainly about the user's home.
const SPELLED_STATE = /(["'`])\.intentic(\/[^"'`${\n]*)?\1/;

// A spelled `.intentic/…` here is the stronger form: `statePath()` takes a literal-union type tied to the state table,
// and `${STATE_DIR}/…` would throw that guarantee away. The table's declaring files are exempt, since they are the
// union.
const TYPED_STATE_PATH = /state(?:Rel)?Path\(/;
const STATE_TABLE_FILES = new Set([`_shared/sandbox-contract/src/state/workspace-state.ts`]);
// Position claims only: `..` counted past the file's own directory, not a single `..` to a sibling.
const COUNTED_JS = [
    /new URL\(\s*(["'`])\.\.\/\.\./,
    /(resolve|join)\(\s*(import\.meta\.dirname|__dirname)\s*,\s*(["'`])\.\.\/\.\./,
    /(resolve|join)\(\s*(import\.meta\.dirname|__dirname)\s*(,\s*(["'`])\.\.\4){2,}/,
    /createRequire\([^)]*\)\(\s*(["'`])\.\.\/\.\./,
    /dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*,\s*(["'`])\.\.\/\.\./,
];
const COUNTED_SH = [/dirname "\$0"\)\/\.\.\/\.\./, /\$(DIR|SCRIPT_DIR|ROOT)\/\.\.\/\.\./, /BASH_SOURCE\[0\]\}"\)\/\.\.\/\.\./];

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue)$/;
const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const SHELL = /\.(sh|bash)$/;

// Whether this line is an assertion, or a continuation of one not yet terminated.
const ASSERTS = /\b(expect|assert)\s*\(/;
const isAssertion = (lines, i) => {
    if (ASSERTS.test(lines[i])) {
        return true;
    }
    for (let k = i - 1; k >= 0 && k > i - 12; k--) {
        const s = lines[k].trim();
        if (s === `` || s.startsWith(`*`) || s.startsWith(`//`) || s.startsWith(`/*`)) {
            continue;
        }
        if (ASSERTS.test(s)) {
            return true;
        }
        if (s.endsWith(`;`) || s.endsWith(`{`) || s.endsWith(`}`)) {
            return false;
        }
    }
    return false;
};

const isComment = (line) => {
    const s = line.trim();
    return s.startsWith(`*`) || s.startsWith(`//`) || s.startsWith(`/*`) || s.startsWith(`#`);
};

// Escape hatch for a string that looks like a path but is the text under test (a fixture, a transcript), not a
// location. Per line, with a reason: `// path-literals: content, <why>`, on the line or the one above it.
const CONTENT_PRAGMA = /path-literals: content/;

const isShell = (path) => SHELL.test(path) || path.startsWith(`_site/site/public/scripts/`);

// What one line of code spells, `expected` for a test's expectation, which may spell a root; a fixture still goes through
// the constants.
const spelledIn = (content, path, expected) => {
    if (isShell(path)) {
        // A shell script has no import to reach the named constants through.
        return COUNTED_SH.some((pattern) => pattern.test(content)) ? [`counts its way to the repo root: source _tools/scripts/lib/repo-root.sh and call repo_root`] : [];
    }
    const counted = COUNTED_JS.some((pattern) => pattern.test(content));
    const root = !expected && SPELLED_ROOT.test(content) && !ROUTE_CONTEXT.test(content);
    const state = !expected && SPELLED_STATE.test(content) && !/homedir/i.test(content) && !TYPED_STATE_PATH.test(content) && !STATE_TABLE_FILES.has(path);
    return [
        ...(counted ? [`counts its way to a root, use repoRoot()/packageRoot() from @intentic/constants/node`] : []),
        ...(root ? [`spells a root, import WORKSPACE_ROOT / HISTORY_ROOT / HOST_STATE_ROOT from @intentic/constants`] : []),
        ...(state ? [`spells the state dir, import STATE_DIR from @intentic/constants (or use the daemon's statePath())`] : []),
    ];
};

const spelledRoots = (text, path) => {
    const lines = text.split(`\n`);
    const content = (line) => line !== undefined && CONTENT_PRAGMA.test(line);
    return lines.flatMap((line, i) =>
        isComment(line) || content(line) || content(lines[i - 1])
            ? []
            : spelledIn(line, path, TEST.test(path) && isAssertion(lines, i)).map((why) => ({ line: i + 1, why })),
    );
};

export const rules = [
    {
        id: "paths",
        subjects: (path) => !MAY_SPELL_A_ROOT.has(path) && !GENERATED.some((prefix) => path.startsWith(prefix)) && (CODE.test(path) || isShell(path)),
        // It has a pragma of its own, CONTENT_PRAGMA, for what looks like a path and is text.
        allow: false,
        standing: true,
        find: spelledRoots,
        heading: `a new hardcoded path. A location spelled in two files becomes two locations; a counted root breaks silently when its file moves. Use the constants`,
    },
];
