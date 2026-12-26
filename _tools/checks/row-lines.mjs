// A LIST ROW'S SECOND LINE IS A FACT ABOUT THAT ROW: a status, an address, when it last ran. The same sentence under the
// name on every visit is read once and then only makes the list longer, and one such line holds every row of its group
// at the taller height (row.ts `useRowLines`). What it says goes in the name or the group's heading; what a name cannot
// say is drawn in the row's `#hint` card. Taken off Notifications and Voice on 2026-12-26; in the ten weeks before, 58
// of these lines had been written and 59 removed, which is why this is asked of a change and not left to a sweep.
//
// What this reads: a <Row> or <DisclosureRow> whose `description`, attribute or slot, is written out, or is one `t()` of a
// literal key alone. A message handed values, or chosen by a condition, says what is true now, so it is not judged.
import { parsers, unparsed } from "./lib/parsers.mjs";

const SURFACES = /^(?:_editor\/(?:web|desktop-app|ui)\/src|_extensions)\/.*\.vue$/u;
const NOT_FOR_READERS = /\/DesignKit\w*\.vue$/u;
const ROWS = new Set(["Row", "DisclosureRow"]);
const TEXT = 2;
const COMMENT = 3;
const INTERPOLATION = 5;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;

const fixedLookup = (ts, expression) => {
    const [statement] = ts.createSourceFile("row.ts", `(${expression})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS).statements;
    const call = statement?.expression?.expression;
    return (
        call !== undefined &&
        ts.isCallExpression(call) &&
        /^\$?t$/u.test(call.expression.getText()) &&
        call.arguments.length === 1 &&
        (ts.isStringLiteral(call.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(call.arguments[0]))
    );
};

const isFixed = (ts, prop) =>
    prop.type === ATTRIBUTE
        ? prop.name === "description" && (prop.value?.content ?? "") !== ""
        : prop.type === DIRECTIVE && prop.name === "bind" && prop.arg?.content === "description" && prop.exp !== undefined && fixedLookup(ts, prop.exp.content);

// The `#description` slot, when nothing decides whether it is there and all it holds is such a line.
const isFixedSlot = (ts, node) => {
    const directives = (node.props ?? []).filter((prop) => prop.type === DIRECTIVE);
    if (node.tag !== "template" || directives.length !== 1 || directives[0].name !== "slot" || directives[0].arg?.content !== "description") {
        return false;
    }
    const held = node.children.filter((child) => child.type !== COMMENT && !(child.type === TEXT && child.content.trim() === ""));
    return held.length > 0 && held.every((child) => child.type === TEXT || (child.type === INTERPOLATION && fixedLookup(ts, child.content.content)));
};

export const rules = [
    {
        id: "row-lines",
        subjects: (path) => SURFACES.test(path) && !NOT_FOR_READERS.test(path),
        tagged: /\.vue$/u,
        standing: true,
        find: (text, path) => {
            const { sfc, ts } = parsers() ?? {};
            const ast =
                sfc === undefined || !/description=|#description/u.test(text)
                    ? undefined
                    : sfc.parse(text, { filename: path, sourceMap: false }).descriptor.template?.ast;
            const visit = (node) => [
                ...(ROWS.has(node.tag)
                    ? [...node.props.filter((prop) => isFixed(ts, prop)), ...node.children.filter((child) => isFixedSlot(ts, child))].map((said) => ({
                          index: said.loc.start.offset,
                          why: said.loc.source,
                      }))
                    : []),
                ...[...(node.children ?? []), ...(node.branches ?? [])].flatMap(visit),
            ];
            return ast === undefined || ast === null ? [] : visit(ast);
        },
        partial: unparsed,
        heading:
            "A row explained by a fixed line under its name (say it in the name or the group's heading, or draw it in the row's `#hint` card; a line that has to stay in sight, as one about money, privacy or losing data does, says why in an `allow(row-lines): <reason>` comment above the row)",
    },
];
