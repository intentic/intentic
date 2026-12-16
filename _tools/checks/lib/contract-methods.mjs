// Which sandbox procedures change something: every procedure of the sandbox contract with the HTTP method it is served
// on, read from the contract's own source with the TypeScript compiler, since the checks never import the code they
// judge. A procedure served on GET (or HEAD, OPTIONS) reads; every other method writes.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nameOf, stringProperty, unwrap } from "./ts-nodes.mjs";

const CONTRACT = `_shared/sandbox-contract/src`;

/** The methods a request reads with. */
export const READS = new Set([`GET`, `HEAD`, `OPTIONS`]);

// The method a procedure's chain declares in its `.route({ method })`.
const routeMethod = (ts, node) => {
    let method;
    const visit = (at) => {
        if (method !== undefined) {
            return;
        }
        const options =
            ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression) && at.expression.name.text === `route`
                ? at.arguments[0]
                : undefined;
        if (options !== undefined && ts.isObjectLiteralExpression(options)) {
            method = stringProperty(ts, options, `method`);
        }
        ts.forEachChild(at, visit);
    };
    visit(node);
    return method?.toUpperCase();
};

// Every top-level `const` of one module, by name, to the value it holds.
const constantsOf = (ts, source) =>
    source.statements
        .filter((statement) => ts.isVariableStatement(statement))
        .flatMap((statement) => statement.declarationList.declarations)
        .filter((declaration) => ts.isIdentifier(declaration.name) && declaration.initializer !== undefined)
        .map((declaration) => [declaration.name.text, unwrap(ts, declaration.initializer)]);

// An object literal's entries as `{ key, value }`; a spread's has no key.
const entriesOf = (ts, object) =>
    object.properties.flatMap((property) => {
        if (ts.isSpreadAssignment(property)) {
            return [{ key: undefined, value: property.expression }];
        }
        const key = nameOf(ts, property.name);
        const value = ts.isPropertyAssignment(property)
            ? property.initializer
            : ts.isShorthandPropertyAssignment(property)
              ? property.name
              : undefined;
        return key === undefined || value === undefined ? [] : [{ key, value }];
    });

/**
 * Every procedure of the sandbox contract, `ns.verb` (or deeper, for a nested group) to the HTTP method it is served on:
 * the `sandboxContract` table in the contract's index, each group's object in `contracts/*.contract.ts`, a spread group
 * or a procedure kept in its own constant followed by name.
 */
export const contractMethods = (ts, root) => {
    const parse = (path) => ts.createSourceFile(path, readFileSync(join(root, path), `utf8`), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const constants = new Map(
        readdirSync(join(root, CONTRACT, `contracts`))
            .filter((file) => file.endsWith(`.contract.ts`))
            .flatMap((file) => constantsOf(ts, parse(`${CONTRACT}/contracts/${file}`))),
    );
    const index = parse(`${CONTRACT}/index.ts`);
    // An import renamed on its way in is read under the name it was exported with.
    const exported = new Map(
        index.statements
            .filter((statement) => ts.isImportDeclaration(statement))
            .flatMap((statement) => statement.importClause?.namedBindings?.elements ?? [])
            .map((specifier) => [specifier.name.text, (specifier.propertyName ?? specifier.name).text]),
    );
    const held = (value) => {
        const at = unwrap(ts, value);
        return at !== undefined && ts.isIdentifier(at) ? constants.get(exported.get(at.text) ?? at.text) : at;
    };
    const groupOf = (value) => {
        const at = held(value);
        return at !== undefined && ts.isObjectLiteralExpression(at) ? at : undefined;
    };
    const methods = new Map();
    // A spread's procedures join the group it is spread into; a property is a nested group or one procedure.
    const read = (prefix, group, seen) => {
        for (const { key, value } of entriesOf(ts, group)) {
            const inner = groupOf(value);
            if (inner !== undefined && !seen.has(inner)) {
                read(key === undefined ? prefix : `${prefix}${key}.`, inner, new Set([...seen, inner]));
            } else if (key !== undefined) {
                methods.set(`${prefix}${key}`, routeMethod(ts, held(value) ?? value));
            }
        }
    };
    const table = new Map(constantsOf(ts, index)).get(`sandboxContract`);
    if (table !== undefined && ts.isObjectLiteralExpression(table)) {
        read(``, table, new Set([table]));
    }
    return new Map([...methods].filter(([, method]) => method !== undefined));
};
