// A hover label is a word or two. `v-tooltip="t(`…`)"` whose English runs longer is a sentence in a box nobody reads:
// say it in two words, or pass a `Tip` (`_editor/ui/src/lib/tooltip.ts`), a compact card of a short headline, its
// figures as rows and one short closing line. A `Tip`'s own parts are held to their own lengths here too.
//
// What this reads: every `v-tooltip` in a translated surface's templates whose words it can resolve, a `t()` with a
// literal key looked up in the English catalog the file reads. A label built in `<script>` or handed down as a prop is
// not something a static read can resolve, so it is not judged. `.overflow` is exempt: its label is the anchor's own
// clipped text, shown whole, not a label anyone wrote. Best-effort before an install, like i18n-literals.mjs.
import { reachableFrom } from "./lib/catalog.mjs";
import { parsers, unparsed } from "./lib/parsers.mjs";

// Words each part may run to; a `{placeholder}` is one word, and a plural's longest form is the one judged.
const LIMITS = { label: 2, title: 3, rowLabel: 2, note: 5 };

// vue-i18n's `{'…'}` literal is text, a `{name}` placeholder one word; a plural is judged by its longest form.
const wordsIn = (message) =>
    Math.max(
        ...message
            .replaceAll(/\{\s*'([^']*)'\s*\}/g, "$1")
            .split("|")
            .map((form) => form.replaceAll(/\{[^}]*\}/g, "X").trim().split(/\s+/).filter(Boolean).length),
    );

const TRANSLATED = ["_editor/web/src/", "_editor/ui/src/", "_editor/desktop-app/src/", "_editor/share-view/src/", "_editor/share-viewer/src/", "_extensions/"];
const NOT_FOR_READERS = new Set(["_editor/web/src/features/settings/DesignKit.vue"]);

const DIRECTIVE = 7;
const isLookup = (ts, node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^\$?t$/.test(node.expression.text);
const keyOf = (ts, call) => {
    const first = call.arguments[0];
    return first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? first.text : undefined;
};
const propName = (ts, property) => (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined);

// Which part of a tip a property's value lands in. A row's label is held to a label's length only inside `rows`; its
// value is a figure or a name and is not judged, nor is anything else an object literal carries.
const TIP_PARTS = { title: "title", note: "note", rows: "rows" };
const innerPart = (name, part) => (name === "label" && part === "rows" ? "rowLabel" : Object.hasOwn(TIP_PARTS, name ?? "") ? TIP_PARTS[name] : undefined);

// The lookups one tooltip expression draws, each with the part of the box it lands in. A lookup's own arguments are
// placeholders' values, never labels, so they are not descended into.
const partsIn = (ts, expression) => {
    const file = ts.createSourceFile("tooltip.ts", `(${expression})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const found = [];
    const visit = (node, part) => {
        if (isLookup(ts, node)) {
            const key = keyOf(ts, node);
            if (key !== undefined) {
                found.push({ key, part });
            }
            return;
        }
        if (ts.isObjectLiteralExpression(node)) {
            for (const property of node.properties.filter((each) => ts.isPropertyAssignment(each))) {
                const inner = innerPart(propName(ts, property), part);
                if (inner !== undefined) {
                    visit(property.initializer, inner);
                }
            }
            return;
        }
        ts.forEachChild(node, (child) => visit(child, part));
    };
    ts.forEachChild(file, (child) => visit(child, "label"));
    return found.filter(({ part }) => part !== "rows");
};

// A `v-tooltip` whose words this reads: not `.overflow`, whose label is the anchor's own text.
const isJudged = (prop) =>
    prop.type === DIRECTIVE && prop.name === "tooltip" && prop.exp !== undefined && !prop.modifiers.some((modifier) => (modifier.content ?? modifier) === "overflow");


const tooLong = (ts, path, tree, prop) =>
    partsIn(ts, prop.exp.content).flatMap(({ key, part }) => {
        const english = reachableFrom(tree, path).find(({ messages }) => messages.has(key))?.messages.get(key);
        return english === undefined || wordsIn(english) <= LIMITS[part]
            ? []
            : [{ line: prop.loc.start.line, why: `${part === "label" ? "" : `${part}: `}${key} = ${JSON.stringify(english)} (${wordsIn(english)} words, ${LIMITS[part]} at most)` }];
    });

export const rules = [
    {
        id: "tooltip-words",
        subjects: (path) => path.endsWith(".vue") && TRANSLATED.some((dir) => path.startsWith(dir)) && !NOT_FOR_READERS.has(path),
        allow: false,
        // A label's words are the catalog's.
        crossFile: true,
        find: (text, path, { tree }) => {
            const { sfc, ts } = parsers() ?? {};
            const ast = sfc === undefined || !text.includes("v-tooltip") ? undefined : sfc.parse(text, { filename: path, sourceMap: false }).descriptor.template?.ast;
            const visit = (node) => [
                ...(node.props ?? []).filter(isJudged).flatMap((prop) => tooLong(ts, path, tree, prop)),
                ...[...(node.children ?? []), ...(node.branches ?? [])].flatMap(visit),
            ];
            return ast === undefined || ast === null ? [] : visit(ast);
        },
        partial: unparsed,
        heading:
            "A hover label longer than a word or two (say it in two words, or pass a `Tip` card from @intentic/ui: a short title, figures as rows, one short note)",
    },
];
