// The site's syntax theme, for Astro's <Code theme={...}> and for the code in a Markdown page (astro.config.mjs). It says which scope takes which ink; the ink is the look's
// (`--code-*`, src/styles/looks), so a block of code changes with the page around it. Keywords carry the one signal, everything
// else is a neutral: code reads as part of the page, not a rainbow.
//
// An untyped literal, since shiki is only a transitive dep (bundled by Astro) and its types aren't importable here: the call
// site checks the shape.
export const siteCode = {
    name: "intentic",
    bg: "var(--role-code-fill)",
    fg: "var(--code-ink)",
    settings: [
        { settings: { foreground: "var(--code-ink)", background: "var(--role-code-fill)" } },
        { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "var(--code-comment)", fontStyle: "italic" } },
        {
            scope: [
                "keyword",
                "keyword.control",
                "keyword.operator.new",
                "keyword.operator.expression",
                "storage",
                "storage.type",
                "storage.modifier",
                "modifier",
            ],
            settings: { foreground: "var(--code-keyword)" },
        },
        {
            scope: ["constant.numeric", "constant.language", "constant.language.boolean", "support.constant"],
            settings: { foreground: "var(--code-constant)" },
        },
        { scope: ["string", "string.quoted", "string.template", "constant.other.symbol"], settings: { foreground: "var(--code-string)" } },
        { scope: ["punctuation.definition.string"], settings: { foreground: "var(--code-quote)" } },
        {
            scope: ["entity.name.type", "support.type", "support.class", "entity.name.class", "entity.other.inherited-class"],
            settings: { foreground: "var(--code-type)" },
        },
        { scope: ["entity.name.function", "support.function", "meta.function-call.generic"], settings: { foreground: "var(--code-call)" } },
        { scope: ["variable", "variable.other", "meta.definition.variable", "variable.parameter"], settings: { foreground: "var(--code-ink)" } },
        {
            scope: ["meta.object-literal.key", "support.type.property-name", "variable.other.property", "entity.name.tag"],
            settings: { foreground: "var(--code-key)" },
        },
        {
            scope: ["punctuation", "meta.brace", "keyword.operator", "punctuation.separator", "punctuation.terminator"],
            settings: { foreground: "var(--code-comment)" },
        },
    ],
};
