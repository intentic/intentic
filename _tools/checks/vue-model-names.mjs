// A `defineModel` name is a plain string literal, never a template literal. vue-tsc 3 reads either, but the TypeScript 7
// content mappers (`@vue/content-mapper` 4, and the Rust port of it) write the name into their virtual code as it is
// spelled, and a backticked one comes out as code that does not parse: measured 2026-10-26 on _editor/web, 33 such names
// in 25 components made 77 syntax errors, and a syntax error stops the checker before it checks a single type. Those
// mappers are what lets tsrs or tsgo check the app in seconds where vue-tsc takes minutes.

// `defineModel(` or `defineModel<T>(`, then a backtick as the first argument.
const BACKTICKED = /defineModel\s*(?:<[^()]*?>)?\s*\(\s*`/g;

export const rules = [
    {
        id: "vue-model-names",
        subjects: (path) => path.endsWith(".vue"),
        allow: false,
        patterns: [{ reach: BACKTICKED, why: () => "" }],
        heading: "a `defineModel` named with a template literal, which the TypeScript 7 Vue content mappers turn into code that does not parse: name it with a plain string",
    },
];
