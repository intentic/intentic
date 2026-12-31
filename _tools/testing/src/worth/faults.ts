import { createHash } from "node:crypto";
import ts from "@typescript/typescript6";
import { parse } from "vue/compiler-sfc";
import { regexFaults } from "./regex-faults.ts";

// THE WAYS A FILE IS BROKEN, one small change each: a condition that is always taken, a comparison one off, a call that
// never happens, a word that is empty. A test that still passes with the change in place did not depend on that piece of
// code, whatever its coverage says. The same text always gives the same list, in the same order.
//
// Left alone, since a change there tells nothing about a test: types and imports, what is written to a log, and prose. A
// string is prose once it holds a space, unless something searches or splits by it: the wording of a message is not worth
// a test here.

export interface Fault {
    /** The file it is in, from the repository's top. */
    readonly path: string;
    readonly start: number;
    readonly end: number;
    readonly text: string;
    readonly line: number;
    readonly kind: string;
    /** What stood there. */
    readonly was: string;
    /** The same for the same change to the same line of code, wherever that line has moved in the file. */
    readonly id: string;
}

/** `source` with the fault in it. */
export const brokenBy = (source: string, { start, end, text }: Pick<Fault, "start" | "end" | "text">): string =>
    source.slice(0, start) + text + source.slice(end);

type Add = (from: number, to: number, text: string, kind: string) => void;

const OPPOSITE: Partial<Record<ts.SyntaxKind, readonly string[]>> = {
    [ts.SyntaxKind.EqualsEqualsEqualsToken]: ["!=="],
    [ts.SyntaxKind.ExclamationEqualsEqualsToken]: ["==="],
    [ts.SyntaxKind.EqualsEqualsToken]: ["!="],
    [ts.SyntaxKind.ExclamationEqualsToken]: ["=="],
    [ts.SyntaxKind.LessThanToken]: [">=", "<="],
    [ts.SyntaxKind.LessThanEqualsToken]: [">", "<"],
    [ts.SyntaxKind.GreaterThanToken]: ["<=", ">="],
    [ts.SyntaxKind.GreaterThanEqualsToken]: ["<", ">"],
    [ts.SyntaxKind.AmpersandAmpersandToken]: ["||"],
    [ts.SyntaxKind.BarBarToken]: ["&&"],
    [ts.SyntaxKind.PlusToken]: ["-"],
    [ts.SyntaxKind.MinusToken]: ["+"],
    [ts.SyntaxKind.AsteriskToken]: ["/"],
    [ts.SyntaxKind.SlashToken]: ["*"],
};
const COMPARES = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanToken,
    ts.SyntaxKind.GreaterThanEqualsToken,
]);
// Methods whose twin does the opposite.
const TWIN = new Map([
    ["some", "every"],
    ["every", "some"],
    ["startsWith", "endsWith"],
    ["endsWith", "startsWith"],
    ["toLowerCase", "toUpperCase"],
    ["toUpperCase", "toLowerCase"],
    ["min", "max"],
    ["max", "min"],
]);
// Calls whose text argument is something looked for, not prose, spaces and all.
const SEARCHES = new Set([
    "replace",
    "replaceAll",
    "split",
    "join",
    "startsWith",
    "endsWith",
    "includes",
    "indexOf",
    "lastIndexOf",
    "padStart",
    "padEnd",
    "repeat",
]);
// Calls whose number argument is a position.
const CUTS = new Set(["slice", "substring", "at", "splice", "padStart", "padEnd", "charAt"]);
const LOGS = /^(?:await )?(?:[\w$.?]+\.)?(?:console|log|logger|say|debug|trace)\b(?:\.\w+)?\s*\(/u;

const isText = (node: ts.Node): boolean => ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);

const calleeName = (call: ts.CallExpression): string | undefined =>
    ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : undefined;

const argumentOf = (node: ts.Node): string | undefined =>
    ts.isCallExpression(node.parent) && node.parent.arguments.some((argument) => argument === node) ? calleeName(node.parent) : undefined;

// What a thrown error or a log line says is wording.
const isWording = (node: ts.Node, source: ts.SourceFile): boolean => {
    for (let at: ts.Node | undefined = node.parent; at !== undefined && !ts.isStatement(at); at = at.parent) {
        if (
            (ts.isNewExpression(at) && at.expression.getText(source).endsWith("Error")) ||
            (ts.isCallExpression(at) && LOGS.test(at.getText(source)))
        ) {
            return true;
        }
    }
    return false;
};

// In a component, a word with hyphens in it is a class, and no test here asserts on looks (house rule).
const CLASS_NAME = /^[\w:!]+(?:-[\w:/.[\]%]+)+$/u;

const isName = (node: ts.Node): boolean =>
    (ts.isPropertyAssignment(node.parent) ||
        ts.isMethodDeclaration(node.parent) ||
        ts.isPropertyDeclaration(node.parent) ||
        ts.isEnumMember(node.parent)) &&
    node.parent.name === node;

const stringFaults = (node: ts.StringLiteralLike, source: ts.SourceFile, add: Add): void => {
    const searched = SEARCHES.has(argumentOf(node) ?? "");
    const directive = ts.isExpressionStatement(node.parent);
    const styled = source.fileName.includes(".vue.") && CLASS_NAME.test(node.text);
    if (node.text !== "" && !directive && !styled && !isName(node) && (searched || !/\s/u.test(node.text)) && !isWording(node, source)) {
        add(node.getStart(source), node.end, `""`, "text emptied");
    }
};

const numberFaults = (node: ts.NumericLiteral, source: ts.SourceFile, add: Add): void => {
    const { parent } = node;
    const counted =
        ts.isBinaryExpression(parent) &&
        (COMPARES.has(parent.operatorToken.kind) ||
            parent.operatorToken.kind === ts.SyntaxKind.PlusToken ||
            parent.operatorToken.kind === ts.SyntaxKind.MinusToken);
    if ((counted || CUTS.has(argumentOf(node) ?? "")) && Number.isSafeInteger(Number(node.text))) {
        add(node.getStart(source), node.end, String(Number(node.text) + 1), "number one more");
    }
};

// `list[0] ?? ""` is there for the type checker, which cannot see that the item exists: taking the fallback away changes
// nothing, and 10 of the 13 fallbacks nobody missed in `_tools/base/src/text` were these (2026-12-31).
const PICKS = new Set(["at", "codePointAt", "charCodeAt", "shift", "pop"]);
const isPick = (node: ts.Expression): boolean =>
    ts.isElementAccessExpression(node) ||
    (ts.isPropertyAccessExpression(node) && isPick(node.expression)) ||
    (ts.isCallExpression(node) && PICKS.has(calleeName(node) ?? ""));

const binaryFaults = (node: ts.BinaryExpression, source: ts.SourceFile, add: Add): void => {
    const operator = node.operatorToken;
    const joins = operator.kind === ts.SyntaxKind.PlusToken && (isText(node.left) || isText(node.right));
    for (const other of joins ? [] : (OPPOSITE[operator.kind] ?? [])) {
        add(operator.getStart(source), operator.end, other, `${operator.getText(source)} became ${other}`);
    }
    if (operator.kind === ts.SyntaxKind.QuestionQuestionToken && !isPick(node.left)) {
        add(node.left.end, node.end, "", "fallback dropped");
    }
};

const conditionFaults = (condition: ts.Expression, source: ts.SourceFile, add: Add, values: readonly string[]): void => {
    for (const value of values) {
        add(condition.getStart(source), condition.end, value, `condition always ${value}`);
    }
};

const callFaults = (node: ts.CallExpression, source: ts.SourceFile, add: Add): void => {
    const twin = TWIN.get(calleeName(node) ?? "");
    if (twin !== undefined && ts.isPropertyAccessExpression(node.expression)) {
        const { name } = node.expression;
        add(name.getStart(source), name.end, twin, `${name.text} became ${twin}`);
    }
};

const statementFaults = (node: ts.Statement, source: ts.SourceFile, add: Add): void => {
    const [from, to] = [node.getStart(source), node.end];
    if (ts.isThrowStatement(node)) {
        add(from, to, ";", "nothing thrown");
    } else if (ts.isExpressionStatement(node)) {
        const called = ts.isAwaitExpression(node.expression) ? node.expression.expression : node.expression;
        if (ts.isCallExpression(called) && !LOGS.test(node.getText(source))) {
            add(from, to, ";", "call left out");
        }
    }
};

const nodeFaults = (node: ts.Node, source: ts.SourceFile, add: Add): void => {
    if (ts.isBinaryExpression(node)) {
        binaryFaults(node, source, add);
    } else if (ts.isIfStatement(node)) {
        conditionFaults(node.expression, source, add, ["true", "false"]);
    } else if (ts.isConditionalExpression(node)) {
        conditionFaults(node.condition, source, add, ["true", "false"]);
    } else if (ts.isWhileStatement(node)) {
        // Always true would only ever hang.
        conditionFaults(node.expression, source, add, ["false"]);
    } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        add(node.getStart(source), node.operand.getStart(source), "", "! dropped");
    } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
        const other = node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true";
        add(node.getStart(source), node.end, other, `${node.getText(source)} became ${other}`);
    } else if (ts.isReturnStatement(node) && node.expression !== undefined) {
        add(node.expression.getStart(source), node.expression.end, "undefined", "nothing returned");
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
        add(node.body.getStart(source), node.body.end, "undefined", "nothing returned");
    } else if (ts.isStringLiteralLike(node)) {
        stringFaults(node, source, add);
    } else if (ts.isNumericLiteral(node)) {
        numberFaults(node, source, add);
    } else if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
        for (const { text, kind } of regexFaults(node.getText(source))) {
            add(node.getStart(source), node.end, text, kind);
        }
    } else if (ts.isCallExpression(node)) {
        callFaults(node, source, add);
    } else if (ts.isStatement(node)) {
        statementFaults(node, source, add);
    }
};

const isErased = (node: ts.Node): boolean =>
    ts.isTypeNode(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isImportDeclaration(node) ||
    ts.isExportDeclaration(node) ||
    (ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword));

const scriptFaults = (name: string, text: string, add: Add): void => {
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
        if (!isErased(node)) {
            nodeFaults(node, source, add);
            ts.forEachChild(node, visit);
        }
    };
    visit(source);
};

// Directives that decide whether something is on the page.
const DECIDES = new Set(["if", "else-if", "show"]);
const DIRECTIVE = 7;

interface TemplateNode {
    readonly props?: readonly {
        readonly type: number;
        readonly name: string;
        readonly exp?: {
            readonly loc: { readonly start: { readonly offset: number }; readonly end: { readonly offset: number }; readonly source: string };
        };
    }[];
    readonly children?: readonly TemplateNode[];
}

const templateFaults = (node: TemplateNode, source: string, add: Add): void => {
    for (const { type, name, exp } of node.props ?? []) {
        if (type === DIRECTIVE && DECIDES.has(name) && exp !== undefined) {
            const [from, to] = [exp.loc.start.offset, exp.loc.end.offset];
            if (source.slice(from, to) === exp.loc.source) {
                add(from, to, "true", `v-${name} always true`);
                add(from, to, "false", `v-${name} always false`);
            }
        }
    }
    for (const child of node.children ?? []) {
        // An expression or a text among them has neither props nor children.
        if (typeof child === "object") {
            templateFaults(child, source, add);
        }
    }
};

const vueFaults = (path: string, text: string, add: Add): void => {
    const { descriptor, errors } = parse(text, { filename: path });
    if (errors.length > 0) {
        return;
    }
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
        if (block !== null) {
            const from = block.loc.start.offset;
            scriptFaults(`${path}.${block.lang ?? "ts"}`, block.content, (start, end, changed, kind) => add(from + start, from + end, changed, kind));
        }
    }
    if (descriptor.template?.ast !== undefined) {
        // SAFETY: the compiler's own element tree, read by the four fields named above, each looked at before use.
        templateFaults(descriptor.template.ast as unknown as TemplateNode, text, add);
    }
};

const lineIndex = (text: string): ((offset: number) => number) => {
    const starts = [0];
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
        starts.push(at + 1);
    }
    return (offset) => {
        const next = starts.findIndex((start) => start > offset);
        return next === -1 ? starts.length : next;
    };
};

/** Every way `text`, the file at `path`, is broken. */
export const faultsIn = (path: string, text: string): Fault[] => {
    const lineOf = lineIndex(text);
    const lines = text.split("\n");
    const seen = new Set<string>();
    const alike = new Map<string, number>();
    const found: Omit<Fault, "id">[] = [];
    const add: Add = (start, end, changed, kind) => {
        const was = text.slice(start, end);
        const place = `${String(start)}:${String(end)}:${changed}`;
        if (was !== changed && !seen.has(place)) {
            seen.add(place);
            found.push({ path, start, end, text: changed, line: lineOf(start), kind, was });
        }
    };
    if (path.endsWith(".vue")) {
        vueFaults(path, text, add);
    } else {
        scriptFaults(path, text, add);
    }
    return found
        .toSorted((a, b) => a.start - b.start || a.end - b.end || (a.text < b.text ? -1 : 1))
        .map((fault) => {
            const like = [path, fault.kind, fault.was, lines[fault.line - 1]?.trim() ?? ""].join("\0");
            const nth = alike.get(like) ?? 0;
            alike.set(like, nth + 1);
            return {
                ...fault,
                id: createHash("sha1")
                    .update(`${like}\0${String(nth)}`)
                    .digest("hex")
                    .slice(0, 12),
            };
        });
};
