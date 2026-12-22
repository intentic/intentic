// No new handler that throws the error away: `.catch(() => undefined)`, an empty `catch {}`, a `catch` that only
// returns a literal. Each turns every failure (EACCES, a timeout, a bug's TypeError) into the same quiet "absent", so
// the one it was written for and the ones nobody foresaw read alike. Narrow instead (`undefinedIfMissing` from
// @intentic/base/errors, a status check) or log what failed. A read that failed is never written back as a default, and
// a guard fails closed. A discard that is right says why: `// allow(silent-catch): <reason>` in it, on its line, or in
// the comment above it (lib/allow.mjs).
import { pragmaReason } from "./lib/allow.mjs";

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue)$/;
// A suite asserts on failures on purpose, and generated or vendored output is fixed at its source.
const EXEMPT = /(\.(test|spec|bench)\.[cm]?[jt]sx?$|(^|\/)(e2e|dist|node_modules|vendor)\/|\/testing\.ts$|\.testing\.ts$|\.d\.[cm]?ts$)/;
const GENERATED = [`_site/site/public/`, `_editor/web/public/ext-shims/`, `_sandbox/sandbox/operator-templates/`];
// This file spells every shape it looks for.
const SELF = `_tools/checks/silent-catch.mjs`;

// Whitespace and comments only: what an empty body may hold.
const NOTHING = String.raw`\s*(?:(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*`;
// A value that stands in for the result without saying what went wrong.
const LITERAL = String.raw`(?:undefined|null|void 0|false|true|0|\[\]|\{\}|""|''|\`\`)`;
// A handler that cannot read the error: no parameter, or one named as a throwaway.
const BLIND = String.raw`(?:\(\s*(?:_\w*(?:\s*:\s*\w+)?)?\s*\)|_\w*)`;
const SHAPES = [
    { why: `.catch discards the error`, pattern: new RegExp(String.raw`\.catch\(\s*(?:async\s*)?${BLIND}\s*=>\s*(?:${LITERAL}|\{${NOTHING}\})\s*\)`, `g`) },
    { why: `empty catch block`, pattern: new RegExp(String.raw`\bcatch\s*(?:\(\s*\w+(?:\s*:\s*\w+)?\s*\))?\s*\{${NOTHING}\}`, `g`) },
    {
        why: `catch returns a literal and drops the error`,
        pattern: new RegExp(String.raw`\bcatch\s*(?:\(\s*\w+(?:\s*:\s*\w+)?\s*\))?\s*\{${NOTHING}return(?:\s+${LITERAL})?\s*;?${NOTHING}\}`, `g`),
    },
];

// The runner reads a comment on the handler's line or above it; one inside its body is read here.
const silentCatches = (text) =>
    text.includes(`catch`)
        ? SHAPES.flatMap(({ why, pattern }) =>
              [...text.matchAll(pattern)].filter(([handler]) => pragmaReason(handler, `silent-catch`) === undefined).map((match) => ({ index: match.index, why })),
          )
        : [];

export const rules = [
    {
        id: "silent-catch",
        subjects: (path) => path !== SELF && CODE.test(path) && !EXEMPT.test(path) && !GENERATED.some((prefix) => path.startsWith(prefix)),
        standing: true,
        find: silentCatches,
        sort: true,
        heading: `a new silent catch: narrow it (undefinedIfMissing, a status check), log it, or say why with // allow(silent-catch): <reason>`,
    },
];
