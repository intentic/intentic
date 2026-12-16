// How control moves through a view's code, as view-lifetime reads it (lib/lifetime-writes.mjs): which binding a name
// means where it is read, and whether a call can run after an `await` has given the view time to close.
import { boundBy, contains, holdsStatements, isFunction, isFunctionValue, unwrap } from "./ts-nodes.mjs";

/* BINDINGS: the declaration a name read in one place means. */

const IMPORTED = Symbol(`imported`);

const importedNames = (ts, statement) => {
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    const named = bindings === undefined ? [] : ts.isNamedImports(bindings) ? bindings.elements.map((element) => element.name) : [bindings.name];
    return [clause?.name, ...named].filter((name) => name !== undefined).map((name) => name.text);
};

// What one statement binds `name` to: the function it holds, null for any other value, IMPORTED, or undefined when it
// does not bind it.
const boundHere = (ts, statement, name) => {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        return statement.name?.text !== name ? undefined : ts.isFunctionDeclaration(statement) ? statement : null;
    }
    if (ts.isImportDeclaration(statement)) {
        return importedNames(ts, statement).includes(name) ? IMPORTED : undefined;
    }
    const declaration = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.find((each) => boundBy(ts, each.name).includes(name))
        : undefined;
    if (declaration === undefined) {
        return undefined;
    }
    const value = declaration.initializer === undefined ? undefined : unwrap(ts, declaration.initializer);
    return ts.isIdentifier(declaration.name) && isFunctionValue(ts, value) ? value : null;
};

// The names a scope binds in its head rather than its body: a function's parameters, a `for`'s declarations, a catch's
// error. None of them is a function this file declares.
const headNames = (ts, node) => {
    if (isFunction(ts, node)) {
        return node.parameters.flatMap((parameter) => boundBy(ts, parameter.name));
    }
    const loop = ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) ? node.initializer : undefined;
    if (loop !== undefined && ts.isVariableDeclarationList(loop)) {
        return loop.declarations.flatMap((declaration) => boundBy(ts, declaration.name));
    }
    return ts.isCatchClause(node) && node.variableDeclaration !== undefined ? boundBy(ts, node.variableDeclaration.name) : [];
};

/**
 * The binding a name read at `identifier` means, found the way the language finds it: each enclosing scope's head, then
 * its statements, out to the module. `{ scope, value, imported }`: the node that declares it, the function it holds (null
 * for any other value), and whether it is an import. Undefined for a global.
 */
export const bindingOf = (ts, identifier) => {
    const name = identifier.text;
    for (let at = identifier.parent; at !== undefined; at = at.parent) {
        if (headNames(ts, at).includes(name)) {
            return { scope: at, value: null };
        }
        const value = holdsStatements(ts, at)
            ? at.statements.map((statement) => boundHere(ts, statement, name)).find((each) => each !== undefined)
            : undefined;
        if (value !== undefined) {
            return value === IMPORTED ? { scope: at, value: null, imported: true } : { scope: at, value };
        }
    }
    return undefined;
};

/* AFTER AN AWAIT: whether a call can run once an `await` before it in the same code has given the view time to close. */

// A promise's continuations run after it settles, as the code after an `await` does.
const CONTINUATIONS = new Set([`then`, `catch`, `finally`]);
// The callbacks that run inside the call they are handed to, before it returns. Any other callback (a listener, a timer)
// runs when something else calls it, so where it was handed over says nothing about when it runs.
const IN_PLACE = new Set([`forEach`, `map`, `flatMap`, `filter`, `find`, `findLast`, `findIndex`, `some`, `every`, `reduce`, `reduceRight`]);

// The nearest function around `node`, or the source file for code at the top of a `<script setup>`.
const enclosing = (ts, node) => {
    let at = node.parent;
    while (at !== undefined && !isFunction(ts, at) && !ts.isSourceFile(at)) {
        at = at.parent;
    }
    return at;
};

// `await nextTick()` waits for a render, not for anything a person could close the view during.
const waitsOnRender = (ts, wait) => {
    const operand = ts.isAwaitExpression(wait) ? unwrap(ts, wait.expression) : undefined;
    return operand !== undefined && ts.isCallExpression(operand) && ts.isIdentifier(operand.expression) && operand.expression.text === `nextTick`;
};

// Every wait of `fn`'s own, not of a function inside it: each `await`, and each `for await` loop, whose body runs after
// one. A render tick is not one.
const waitsOf = (ts, fn) => {
    const found = [];
    const visit = (at) => {
        if (at !== fn && isFunction(ts, at)) {
            return;
        }
        if ((ts.isAwaitExpression(at) && !waitsOnRender(ts, at)) || (ts.isForOfStatement(at) && at.awaitModifier !== undefined)) {
            found.push(at);
        }
        ts.forEachChild(at, visit);
    };
    visit(fn);
    return found;
};

const isLoop = (ts, node) =>
    ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);
const exits = (ts, node) => ts.isReturnStatement(node) || ts.isThrowStatement(node);

// The child of `ancestor` that holds `node`.
const childOf = (ancestor, node) => {
    let at = node;
    while (at.parent !== ancestor) {
        at = at.parent;
    }
    return at;
};

// Whether `from` and `to`, two children of `common`, are two arms of one branch, so one run takes only one of them.
const apart = (ts, common, from, to) =>
    (ts.isIfStatement(common) && from !== common.expression && to !== common.expression) ||
    (ts.isConditionalExpression(common) && from !== common.condition && to !== common.condition) ||
    ts.isCaseBlock(common);

// Whether control that ran `wait` can go on to `call`: not when they sit in two arms of one branch, nor when a block
// that awaited returns or throws before it is left.
const reaches = (ts, wait, call) => {
    let common = wait.parent;
    while (!contains(common, call)) {
        common = common.parent;
    }
    const to = call === common ? undefined : childOf(common, call);
    if (to !== undefined && apart(ts, common, childOf(common, wait), to)) {
        return false;
    }
    for (let at = wait; at !== common; at = at.parent) {
        const block = at.parent;
        const after = holdsStatements(ts, block)
            ? block.statements.slice(block.statements.indexOf(at), block === common ? block.statements.indexOf(to) : undefined)
            : [];
        if (after.some((statement) => exits(ts, statement))) {
            return false;
        }
    }
    return true;
};

// Whether `wait` comes before `call` in one run of `fn`: earlier in the text, inside its arguments, or earlier in a loop
// both stand in, so the next pass meets it first. A `for await` comes before its own body.
const precedes = (ts, fn, wait, call) => {
    if (ts.isForOfStatement(wait) && contains(wait.statement, call)) {
        return true;
    }
    if (contains(wait, call)) {
        return false;
    }
    if (wait.getEnd() <= call.getStart() || contains(call, wait)) {
        return reaches(ts, wait, call);
    }
    for (let at = call.parent; at !== fn && at !== undefined; at = at.parent) {
        if (isLoop(ts, at) && contains(at, wait)) {
            return true;
        }
    }
    return false;
};

/**
 * Whether `call` can run after an `await` in the view's code (`regions`, lib/lifetime-writes.mjs): in its own function,
 * in a promise's continuation, or in the function an in-place callback (`forEach`, `map`) runs inside.
 */
export const afterAwait = (ts, call, regions) => {
    let node = call;
    for (;;) {
        const fn = enclosing(ts, node);
        if (fn === undefined) {
            return false;
        }
        if (waitsOf(ts, fn).some((wait) => precedes(ts, fn, wait, node))) {
            return true;
        }
        // A function kept for later runs when it is called, not where it was written.
        const handedTo =
            !ts.isSourceFile(fn) && !regions.includes(fn) && ts.isCallExpression(fn.parent) && fn.parent.arguments.includes(fn)
                ? fn.parent
                : undefined;
        const callee = handedTo === undefined ? undefined : unwrap(ts, handedTo.expression);
        const name = callee !== undefined && ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
        if (CONTINUATIONS.has(name)) {
            return true;
        }
        if (!IN_PLACE.has(name)) {
            return false;
        }
        node = handedTo;
    }
};
