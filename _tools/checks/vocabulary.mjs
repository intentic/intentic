// A word this repository retired may not be spelled again; `_tools/constants/src/vocabulary.mjs` holds each retired word
// and what replaced it.
//
// Exemptions are by REASON, not by path list: `_tools/nav/baselines/` holds recorded measurements of older trees.
// Everything else in the checkout is read.

import { RETIRED, retiredIn } from "../constants/src/vocabulary.mjs";
import { regexPrefilter } from "./lib/literals.mjs";

// Text this check can read; a binary or a lockfile carries no prose to fix.
const READABLE = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue|astro|css|md|json|toml|yml|yaml|rs|blood|sh|html)$/;
const EXEMPT = [
    { test: (path) => path.startsWith("_tools/nav/baselines/"), why: "recorded measurements of trees that had those names" },
    { test: (path) => path === "_tools/constants/src/vocabulary.mjs", why: "the table itself" },
    { test: (path) => path === "_tools/checks/vocabulary.mjs", why: "this file" },
    { test: (path) => path.endsWith("contract.lock.json"), why: "generated from the schemas, not written by hand" },
    {
        test: (path) => /\/store\/generated\/state-(shapes|defaults)\.(ts|json)$/.test(path),
        why: "every shape and default a stored document has had, generated from release history: the old names are what it records",
    },
    { test: (path) => path === "docs/architecture/index.json", why: "generated from the package READMEs, not written by hand" },
    {
        test: (path) => path === "_shared/sandbox-contract/src/events/land-breakage.ts",
        why: "the exact openings of two retired prompts that stored records hold; the chat recognises them byte for byte, so their words cannot change",
    },
];

// Only the entries whose required literals a file holds are run over its lines (lib/literals.mjs): the rest cannot match.
const candidates = regexPrefilter(RETIRED.map((entry) => entry.pattern));
const respelled = (text) =>
    retiredIn(
        text,
        candidates(text).map((index) => RETIRED[index]),
    ).map(({ line, id, became, text: said }) => ({ line, why: `"${id}" was retired, say ${became}`, quote: said }));

export const rules = [
    {
        id: "vocabulary",
        subjects: (path) => READABLE.test(path) && !EXEMPT.some(({ test }) => test(path)),
        allow: false,
        find: respelled,
        heading: "a word this repository retired, spelled again (_tools/constants/src/vocabulary.mjs says what each became)",
    },
];
