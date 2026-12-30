// No English typed into a template the app ships. A label written as `<Button label="Save">` cannot be translated,
// cannot be found by anyone counting what is left to translate, and reaches a Polish reader in English — so the words
// live in a catalog and the template asks for them: `:label="t(\`ui.action.save\`)"`.
// What this does not judge: the sandbox daemon, the CLIs, the site (Astro has its own routing-based i18n), and the
// standalone extension repositories, none of which render through vue-i18n.
// Best-effort before an install: vouches for less when vue/compiler-sfc cannot be resolved.
import { eagerTranslationsIn } from "./lib/eager-labels.mjs";
import { parsers, unparsed } from "./lib/parsers.mjs";
import { visibleLiterals } from "./lib/visible-text.mjs";

// Every surface that mounts vue-i18n. A .vue file outside them (the seed template an extension author copies) has no
// catalog to put words in.
const TRANSLATED = ["_editor/web/src/", "_editor/ui/src/", "_editor/desktop-app/src/", "_editor/share-viewer/src/", "_extensions/"];

// Screens that are not shipped to a reader, so their words are not a translator's problem.
const NOT_FOR_READERS = new Set([
    "_editor/web/src/features/settings/DesignKit.vue", // the dev-only design kit, mounted behind import.meta.env.DEV
    "_editor/web/src/features/settings/DesignKitAssistants.vue", // a section of that kit, mounted only inside it
    "_editor/web/src/features/settings/DesignKitDock.vue", // another section of that kit, mounted only inside it
    "_editor/web/src/features/settings/DesignKitDockSeats.vue", // that section's working example
    "_editor/web/src/features/settings/DesignKitRoles.vue", // the kit's first section, mounted only inside it
    "_editor/web/src/local/repair/RepairKitSection.vue", // the local Repair view's states, routed only under DEV (/kit/repair)
]);

// The modules whose words reach a reader by argument (SPOKEN_ARGUMENT, below).
const isModule = (path) => path.endsWith(".ts") && !/\.(test|d)\.ts$/.test(path) && !path.includes("/testing/") && !path.endsWith("/testing.ts");

const typedIn = (read, path, text) =>
    visibleLiterals(text, path, read).map((finding) => {
        const words = finding.kind === "run" ? finding.parts.map((part) => part.text ?? "{…}").join("") : finding.text;
        return { line: finding.line, why: `${finding.kind === "text" || finding.kind === "run" ? "" : `${finding.name}=`}${JSON.stringify(words.trim())}` };
    });

// THE SAME RULE FOR WORDS CODE SAYS. A template is not the only way English reaches the screen: a notice, a receipt and
// the line a failed write reports are handed to a helper as an argument, from a plain `.ts` module. The helpers and
// which argument each one draws; `warn` is the notification one, never `console.warn`, and `run` is the store's
// `run(task, wrote)`, whose second argument is the failure's own sentence.
const SPOKEN_ARGUMENT = new Map([
    ["say", 0],
    ["sayDeleted", 0],
    ["warn", 0],
    ["noticeOf", 0],
    ["noticeFrom", 1],
    ["run", 1],
]);
// A string or template whose own text has a word in it; a key, a path or a bare interpolation has none.
const spokenLiteral = (ts, node) =>
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) &&
    /[A-Za-z]{2}/.test(ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ") : node.text);
const calleeName = (ts, callee) => (ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined);
const spokenIn = ({ ts }, path, text) => {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const found = [];
    const visit = (node) => {
        if (ts.isCallExpression(node)) {
            const name = calleeName(ts, node.expression);
            const at = name === undefined ? undefined : SPOKEN_ARGUMENT.get(name);
            const console = ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === "console";
            const argument = at === undefined ? undefined : node.arguments[at];
            if (argument !== undefined && !console && spokenLiteral(ts, argument)) {
                found.push({ index: argument.getStart(source), why: argument.getText(source).slice(0, 100), heading: SPOKEN });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};
const SPOKEN = "English handed to a notice, a receipt or a failure line from code (move it to the catalog and pass `t(…)`)";

// A LABEL IS TRANSLATED WHEN IT IS READ (lib/eager-labels.mjs): no `t(…)` that runs once, at module scope or the top of a
// `<script setup>`. One that is right where it stands says why with `// allow(i18n-literals): <reason>`.
const eagerIn = (read, path, text) => eagerTranslationsIn(read, text, path).map(({ line, text: label }) => ({ line, why: label.slice(0, 100), heading: EAGER }));
const EAGER =
    "a label translated once, at module scope or the top of `<script setup>`: it keeps the language it was built in after the reader switches, so call `t` where the label is read (in the function, getter or `computed` that shows it)";

export const rules = [
    {
        id: "i18n-literals",
        subjects: (path) => TRANSLATED.some((dir) => path.startsWith(dir)) && (path.endsWith(".vue") ? !NOT_FOR_READERS.has(path) : isModule(path)),
        standing: true,
        find: (text, path) => {
            const read = parsers();
            return read === undefined ? [] : [...(path.endsWith(".vue") ? typedIn : spokenIn)(read, path, text), ...eagerIn(read, path, text)];
        },
        partial: unparsed,
        heading: "English typed into a template instead of a catalog, so no translation can reach it (move it to the package's locales/en.json and call `t`)",
    },
];
