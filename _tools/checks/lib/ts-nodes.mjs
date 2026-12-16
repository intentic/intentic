// Small readers of the TypeScript compiler's syntax tree, for the checks that read code with it (view-lifetime and the
// modules under it). Each takes the compiler as `ts`, since a check finds it in the install (lib/repo.mjs
// `installedModule`) rather than importing it: the checks run before one too.

/** `node` with the wrappers that hand an expression through unchanged taken off: parentheses, `as`, `satisfies`, `!`. */
export const unwrap = (ts, node) => {
    let at = node;
    while (
        at !== undefined &&
        (ts.isParenthesizedExpression(at) ||
            ts.isAsExpression(at) ||
            ts.isSatisfiesExpression(at) ||
            ts.isNonNullExpression(at) ||
            ts.isTypeAssertionExpression(at))
    ) {
        at = at.expression;
    }
    return at;
};

/** A property's or a member's name as text, when it is written out. */
export const nameOf = (ts, name) => (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isPrivateIdentifier(name) ? name.text : undefined);

/** The string an object literal's `key` property holds, when it is written out as one. */
export const stringProperty = (ts, object, key) => {
    const property = object.properties.find((each) => ts.isPropertyAssignment(each) && nameOf(ts, each.name) === key);
    const value = property === undefined ? undefined : unwrap(ts, property.initializer);
    return value !== undefined && ts.isStringLiteralLike(value) ? value.text : undefined;
};

/** Whether `node` is a function of any spelling: its body runs when it is called, not where it is written. */
export const isFunction = (ts, node) =>
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessor(node) ||
    ts.isSetAccessor(node);

/** An arrow or a function expression: a function written as a value. */
export const isFunctionValue = (ts, node) => node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** The node that holds a list of statements: a block, a module, a switch's case. */
export const holdsStatements = (ts, node) => ts.isBlock(node) || ts.isSourceFile(node) || ts.isCaseClause(node) || ts.isDefaultClause(node);

/** The names a binding pattern declares: `a`, `{ a, b: c }`, `[a, , ...rest]`. */
export const boundBy = (ts, name) =>
    ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundBy(ts, element.name)));

/** Whether an identifier reads a binding, rather than naming a member, a key, a type or a label. */
export const reads = (ts, node) => {
    const parent = node.parent;
    const names =
        (ts.isPropertyAccessExpression(parent) ||
            ts.isPropertyAssignment(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isPropertyDeclaration(parent)) &&
        parent.name === node;
    return (
        !names && !(ts.isBindingElement(parent) && parent.propertyName === node) && !ts.isTypeReferenceNode(parent) && !ts.isLabeledStatement(parent)
    );
};

/** Whether `inner` lies within `outer`'s text. */
export const contains = (outer, inner) => outer.getStart() <= inner.getStart() && inner.getEnd() <= outer.getEnd();

/**
 * A callee as the names it is reached by: `scope.rpc.agents?.stop` is `[scope, rpc, agents, stop]`. A root that is not a
 * name (a call, `this`) adds none.
 */
export const chainOf = (ts, callee) => {
    const names = [];
    let at = unwrap(ts, callee);
    for (;;) {
        if (ts.isPropertyAccessExpression(at)) {
            names.unshift(at.name.text);
        } else if (ts.isElementAccessExpression(at) && ts.isStringLiteralLike(at.argumentExpression)) {
            names.unshift(at.argumentExpression.text);
        } else {
            break;
        }
        at = unwrap(ts, at.expression);
    }
    return ts.isIdentifier(at) ? [at.text, ...names] : names;
};

/** `compute`, answered once per key. A key asked again while it is being answered (a function that calls itself) is no. */
export const memo = (compute) => {
    const known = new Map();
    return (key) => {
        if (!known.has(key)) {
            known.set(key, false);
            known.set(key, compute(key));
        }
        return known.get(key);
    };
};
