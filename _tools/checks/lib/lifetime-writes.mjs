// What view-lifetime.mjs reads a component or a composable for: the places a view owes the server something its own
// lifetime can lose or repeat. Three hazards, each a site of one server write:
//
// - `after-await`: a write, or an `emit` handing a result up, that runs after an `await` in code the view runs. The view
//   may have closed meanwhile: Vue drops an unmounted component's `emit` without a word, and a write's state (running,
//   failed, done) dies with the view, so the press can be made again.
// - `in-watch`: a write fired from a `watch`/`watchEffect` callback. The watch stops when the view closes, so a step
//   promised for later never happens.
// - `on-unmount`: a write in `onUnmounted`/`onBeforeUnmount`/`onScopeDispose`.
//
// A server write is a sandbox procedure the contract serves on another method than GET (`rpc.<ns>.<verb>(`, through
// `sandboxRpc`, `scope.rpc` or `api.sandbox.rpc`), a raw route keyed with another method (`sandboxRaw("POST /…")`), a
// request whose init names another method (`fetch`, `sandboxJson`, `sandboxRequest`, `api.sandbox.request`/`json`), a
// mutation (`.mutate(`, `.mutateAsync(`), and a ledger run (`startOperation(`, the `run` of `useOperation(s)`). A ledger
// run counts in a watch and on unmount, where it never starts once the view has gone; after an `await` it is the
// hand-off the rule asks for ("hand the work to the ledger and let its run finish it"), so it is no site there.
//
// Read with the TypeScript compiler, so a name in a string or a comment is never a site. Work handed on is not the
// view's and is not read: a ledger run's `task`, what `autosave(…)` is given to write, a detached
// `effectScope(true).run(…)`, and a function a local wrapper only runs inside one of those. A local function the view
// calls is followed into, within the file. Kept apart from the check so its suite can feed it text.
import { allowedAt } from "./allow.mjs";
import { READS } from "./contract-methods.mjs";
import { afterAwait, bindingOf } from "./lifetime-flow.mjs";
import { chainOf, contains, isFunction, isFunctionValue, memo, nameOf, reads, stringProperty, unwrap } from "./ts-nodes.mjs";

export const CHECK = `view-lifetime`;

/** Each hazard as a finding says it. */
export const HAZARDS = {
    "after-await": `after an await in the view`,
    "in-watch": `fired from a watch in the view`,
    "on-unmount": `on the view's unmount`,
};

const COMPOSABLE = /^use[A-Z0-9]/;
// Each hook, and which argument its callback is.
const HOOKS = new Map([
    [`watch`, { hazard: `in-watch`, at: 1 }],
    [`watchEffect`, { hazard: `in-watch`, at: 0 }],
    [`watchPostEffect`, { hazard: `in-watch`, at: 0 }],
    [`watchSyncEffect`, { hazard: `in-watch`, at: 0 }],
    [`onUnmounted`, { hazard: `on-unmount`, at: 0 }],
    [`onBeforeUnmount`, { hazard: `on-unmount`, at: 0 }],
    [`onScopeDispose`, { hazard: `on-unmount`, at: 0 }],
]);
// The doors that take a request's init second and send whatever method it names.
const REQUEST_DOORS = new Set([`sandboxJson`, `sandboxRequest`, `fetch`, `window.fetch`, `globalThis.fetch`]);
const SANDBOX_REQUESTS = new Set([`request`, `json`]);
const MUTATIONS = new Set([`mutate`, `mutateAsync`]);
const LEDGER_DOORS = new Set([`useOperation`, `useOperations`]);
// An init spread from a named constant says its method in its name (`{ ...JSON_POST, body }`).
const METHOD_CONSTANT = /(?:^|_)(POST|PUT|PATCH|DELETE)(?:_|$)/;
const RAW_KEY = /^([A-Z]+) \//;

/** The script blocks of `text` that run as a view's setup, each `{ source, firstLine, component }`. */
const blocksOf = ({ ts, sfc }, text, path) => {
    if (!path.endsWith(`.vue`)) {
        return [{ source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS), firstLine: 1, component: false }];
    }
    const block = sfc.parse(text, { filename: path }).descriptor.scriptSetup;
    if (block == null) {
        return [];
    }
    const kind = block.lang === `tsx` || block.lang === `jsx` ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    return [
        {
            source: ts.createSourceFile(`${path}.ts`, block.content, ts.ScriptTarget.Latest, true, kind),
            firstLine: block.loc.start.line,
            component: true,
        },
    ];
};

// The method a request's init names, when it is written where it is sent; undefined for a read or an init this cannot see.
const initMethod = (ts, init) => {
    const object = init === undefined ? undefined : unwrap(ts, init);
    if (object === undefined || !ts.isObjectLiteralExpression(object)) {
        return undefined;
    }
    const spread = object.properties
        .map((property) => (ts.isSpreadAssignment(property) ? unwrap(ts, property.expression) : undefined))
        .map((expression) => (expression !== undefined && ts.isIdentifier(expression) ? METHOD_CONSTANT.exec(expression.text)?.[1] : undefined))
        .find((method) => method !== undefined);
    const method = stringProperty(ts, object, `method`)?.toUpperCase() ?? spread;
    return method === undefined || READS.has(method) ? undefined : method;
};

const calleeName = (ts, value) => (ts.isCallExpression(value) && ts.isIdentifier(value.expression) ? value.expression.text : undefined);
const detachedScope = (ts, value) => calleeName(ts, value) === `effectScope` && value.arguments[0]?.kind === ts.SyntaxKind.TrueKeyword;

// The names a block keeps its doors under: `defineEmits`'s, the ledger's (`useOperation(s)` and their `run`), and
// detached effect scopes'.
const doorsOf = (ts, source) => {
    const doors = { emits: new Set([`emit`]), ledgers: new Set(), ledgerRuns: new Set(), detached: new Set() };
    const record = (declaration) => {
        const value = unwrap(ts, declaration.initializer);
        const callee = calleeName(ts, value);
        if (ts.isIdentifier(declaration.name)) {
            const kept =
                callee === `defineEmits`
                    ? doors.emits
                    : LEDGER_DOORS.has(callee)
                      ? doors.ledgers
                      : detachedScope(ts, value)
                        ? doors.detached
                        : undefined;
            kept?.add(declaration.name.text);
        } else if (ts.isObjectBindingPattern(declaration.name) && LEDGER_DOORS.has(callee)) {
            const runs = declaration.name.elements.filter(
                (element) => nameOf(ts, element.propertyName ?? element.name) === `run` && ts.isIdentifier(element.name),
            );
            runs.forEach((element) => doors.ledgerRuns.add(element.name.text));
        }
    };
    const visit = (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
            record(node);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return doors;
};

// The view's own code: a component's whole setup, or each composable's body.
const regionsOf = (ts, source, component) => {
    if (component) {
        return [source];
    }
    const composables = source.statements.flatMap((statement) =>
        ts.isFunctionDeclaration(statement)
            ? [{ name: statement.name, value: statement }]
            : ts.isVariableStatement(statement)
              ? statement.declarationList.declarations.map((declaration) => ({ name: declaration.name, value: unwrap(ts, declaration.initializer) }))
              : [],
    );
    return composables
        .filter(
            ({ name, value }) =>
                name !== undefined &&
                ts.isIdentifier(name) &&
                COMPOSABLE.test(name.text) &&
                value !== undefined &&
                (ts.isFunctionDeclaration(value) || isFunctionValue(ts, value)),
        )
        .map(({ value }) => value);
};

// The function nearest `region` that holds `node`: the one a setup or composable declares. Undefined at its top level.
const outermost = (ts, node, region) => {
    let found;
    for (let at = node.parent; at !== undefined && at !== region; at = at.parent) {
        found = isFunction(ts, at) ? at : found;
    }
    return found;
};

/**
 * Every site in one file where a view's lifetime can lose or repeat a server write, as `{ line, hazard, what }`, less the
 * ones a `// allow(view-lifetime): <reason>` excuses (at the site, or at the watch or unmount hook it fires from).
 * `parsers` is `{ ts, sfc }`; `methods` is contract-methods.mjs's table.
 */
export const viewLifetimeSites = (parsers, text, path, methods) => {
    const lines = text.split(`\n`);
    return blocksOf(parsers, text, path)
        .flatMap((block) => sitesIn(parsers.ts, block, methods))
        .filter(({ line, hookLine }) => !allowedAt(lines, line, CHECK) && (hookLine === undefined || !allowedAt(lines, hookLine, CHECK)))
        .map(({ line, hazard, what }) => ({ line, hazard, what }))
        .toSorted((a, b) => a.line - b.line);
};

// The calls one block makes, read for what they write: `writeOf(call)` is `{ what, ledger, emit }` or undefined.
const writesOf = (ts, doors, methods, localFunction) => {
    const rpc = (chain) => {
        const at = chain.findLastIndex((name, index) => (name === `rpc` || name === `sandboxRpc`) && index < chain.length - 2);
        const procedure = at === -1 ? undefined : chain.slice(at + 1).join(`.`);
        const method = procedure === undefined ? undefined : methods.get(procedure);
        return method === undefined || READS.has(method) ? undefined : { what: `rpc ${procedure} (${method})` };
    };
    const ledger = (chain) => {
        if (chain.length === 1 && chain[0] === `startOperation`) {
            return { what: `startOperation`, ledger: true };
        }
        const run =
            (chain.length === 1 && doors.ledgerRuns.has(chain[0])) || (chain.length === 2 && chain[1] === `run` && doors.ledgers.has(chain[0]));
        return run ? { what: `${chain.join(`.`)} (a ledger run)`, ledger: true } : undefined;
    };
    const mutation = (chain) => (chain.length >= 2 && MUTATIONS.has(chain.at(-1)) ? { what: chain.slice(-2).join(`.`) } : undefined);
    // Vue's emit, unless the name holds a function of the file's own.
    const emit = (chain, call) =>
        chain.length === 1 && doors.emits.has(chain[0]) && localFunction(call.expression) === undefined ? { what: chain[0], emit: true } : undefined;
    const raw = (chain, call) => {
        const key = chain.join(`.`) === `sandboxRaw` ? unwrap(ts, call.arguments[0]) : undefined;
        const method = key !== undefined && ts.isStringLiteralLike(key) ? RAW_KEY.exec(key.text)?.[1] : undefined;
        return method === undefined || READS.has(method) ? undefined : { what: `sandboxRaw ${key.text}` };
    };
    const request = (chain, call) => {
        const door = REQUEST_DOORS.has(chain.join(`.`)) || (chain.length >= 2 && SANDBOX_REQUESTS.has(chain.at(-1)) && chain.at(-2) === `sandbox`);
        const method = door ? initMethod(ts, call.arguments[1]) : undefined;
        return method === undefined ? undefined : { what: `${chain.slice(-2).join(`.`)} (${method})` };
    };
    const readers = [rpc, ledger, mutation, emit, raw, request];
    return (call) => {
        const chain = chainOf(ts, call.expression);
        for (const reader of readers) {
            const write = reader(chain, call);
            if (write !== undefined) {
                return write;
            }
        }
        return undefined;
    };
};

// What work a block hands on to something that outlives the view: a ledger run's task, what autosave writes with, a
// detached effect scope's body, or a local wrapper's parameter that ends up in one of those. Its writes are that owner's.
const handOffsOf = (ts, doors, binding, localFunction) => {
    // Whether a local function's parameter is only ever run inside work the function hands on.
    const passesOn = (wrapper, index) => {
        const parameter = wrapper.parameters[index];
        if (parameter === undefined || !ts.isIdentifier(parameter.name)) {
            return false;
        }
        const uses = { inside: false, outside: false };
        const visit = (at, handed) => {
            const inside = handed || (at !== wrapper && isFunction(ts, at) && handedOn(at));
            if (ts.isIdentifier(at) && at !== parameter.name && at.text === parameter.name.text && reads(ts, at) && binding(at)?.scope === wrapper) {
                uses[inside ? `inside` : `outside`] = true;
            }
            ts.forEachChild(at, (child) => visit(child, inside));
        };
        visit(wrapper, false);
        return uses.inside && !uses.outside;
    };
    // A ledger run's `task: async () => …` or `async task() { … }`.
    const isTask = (node) => {
        const property = ts.isMethodDeclaration(node)
            ? node
            : ts.isPropertyAssignment(node.parent) && node.parent.initializer === node
              ? node.parent
              : undefined;
        return property !== undefined && nameOf(ts, property.name) === `task` && ts.isObjectLiteralExpression(property.parent);
    };
    // `scope.run(…)` on a detached effect scope, kept in a name or made in place.
    const detachedRun = (callee) => {
        const scope = ts.isPropertyAccessExpression(callee) && callee.name.text === `run` ? unwrap(ts, callee.expression) : undefined;
        return scope !== undefined && ((ts.isIdentifier(scope) && doors.detached.has(scope.text)) || detachedScope(ts, scope));
    };
    const handedOn = memo((node) => {
        if (isTask(node)) {
            return true;
        }
        const call = ts.isCallExpression(node.parent) && node.parent.arguments.includes(node) ? node.parent : undefined;
        if (call === undefined) {
            return false;
        }
        const callee = unwrap(ts, call.expression);
        const wrapper = localFunction(callee);
        return (
            chainOf(ts, callee).join(`.`) === `autosave` ||
            detachedRun(callee) ||
            (wrapper !== undefined && passesOn(wrapper, call.arguments.indexOf(node)))
        );
    });
    return handedOn;
};

// The questions one block's calls are asked: which function a callee names, what a call writes, directly or through a
// local function, and which functions are handed on and so not read.
const readerOf = (ts, { source, component }, methods) => {
    const doors = doorsOf(ts, source);
    const binding = memo((identifier) => bindingOf(ts, identifier));
    // The function a callee names, where this file declares it.
    const localFunction = (expression) => {
        const at = unwrap(ts, expression);
        return at !== undefined && ts.isIdentifier(at) ? (binding(at)?.value ?? undefined) : undefined;
    };
    const writeOf = writesOf(ts, doors, methods, localFunction);
    const handedOn = handOffsOf(ts, doors, binding, localFunction);
    const skipped = (node, root) => node !== root && isFunction(ts, node) && handedOn(node);
    const calleeText = (call) => unwrap(ts, call.expression).getText(source);
    // The write one call makes, directly or through a local function, as `{ what, emit }`: undefined when it makes none
    // `counts` counts. `keeps` says which of the calls a local function makes are this site's to answer.
    const writeAt = (call, counts, keeps, seen) => {
        const write = writeOf(call);
        if (write !== undefined) {
            return counts(write) ? { what: write.what, emit: write.emit === true } : undefined;
        }
        const local = localFunction(call.expression);
        const [inner] = local === undefined || seen.has(local) ? [] : writesIn(local, counts, keeps, new Set([...seen, local]));
        return inner === undefined ? undefined : { what: `${calleeText(call)}() → ${inner.what}`, emit: inner.emit };
    };
    // Each call in `node`'s subtree that writes, as `{ call, what, emit }`.
    const writesIn = (node, counts, keeps = () => true, seen = new Set([node])) => {
        const found = [];
        const visit = (at) => {
            if (skipped(at, node)) {
                return;
            }
            const write = ts.isCallExpression(at) && keeps(at) ? writeAt(at, counts, keeps, seen) : undefined;
            if (write !== undefined) {
                found.push({ call: at, ...write });
            }
            ts.forEachChild(at, visit);
        };
        visit(node);
        return found;
    };
    return { ts, source, component, regions: regionsOf(ts, source, component), binding, localFunction, skipped, writeAt, writesIn };
};

// A write a watch or an unmount fires is that hazard, whatever it awaited on the way. An emit is not one: a watch's or
// an unmount's own emit is still heard.
const hookSites = ({ ts, source, regions, binding, localFunction, skipped, writesIn }, add) => {
    const forHooks = (write) => write.emit !== true;
    const hookOf = (call) => {
        const callee = unwrap(ts, call.expression);
        const bound = ts.isIdentifier(callee) ? binding(callee) : undefined;
        // Vue's hook: a name this file imports or binds nowhere, never one of its own.
        const hook = ts.isIdentifier(callee) && (bound === undefined || bound.imported === true) ? HOOKS.get(callee.text) : undefined;
        const callback = hook === undefined ? undefined : unwrap(ts, call.arguments[hook.at]);
        return callback === undefined ? undefined : { hazard: hook.hazard, callback };
    };
    const sitesOf = (call, { hazard, callback }) => {
        if (isFunctionValue(ts, callback)) {
            writesIn(callback, forHooks).forEach(({ call: site, what }) => add(site, hazard, what, call));
            return;
        }
        // A named function handed to the hook: the site is where it is handed over.
        const local = localFunction(callback);
        const [inner] = local === undefined ? [] : writesIn(local, forHooks);
        if (inner !== undefined) {
            add(callback, hazard, `${callback.getText(source)}() → ${inner.what}`, call);
        }
    };
    const visit = (node) => {
        if (skipped(node, source)) {
            return;
        }
        const hook = ts.isCallExpression(node) ? hookOf(node) : undefined;
        if (hook !== undefined) {
            sitesOf(node, hook);
        }
        ts.forEachChild(node, visit);
    };
    regions.forEach(visit);
};

// What runs after an await, outside every hook. Everything a `<script setup>` says is its component's, and an emit is
// always the view's. A composable's write is the view's only while the code that makes it holds something of the call's
// own (a ref, a parameter, a query it made): a function written inside a composable that moves only module state (an
// upload queue kept for the session) is that module's work.
const awaitSites = ({ ts, component, regions, binding, skipped, writeAt }, add) => {
    const forAwait = (write) => write.ledger !== true;
    const fresh = (call) => !afterAwait(ts, call, regions);
    const ownScopes = new Set(regions.flatMap((region) => [region, ...(ts.isSourceFile(region) || region.body === undefined ? [] : [region.body])]));
    const holdsState = memo((fn) => {
        let holds = false;
        const visit = (at) => {
            const bound = !holds && ts.isIdentifier(at) && reads(ts, at) ? binding(at) : undefined;
            if (bound !== undefined && bound.imported !== true) {
                holds =
                    bound.value === null ? ownScopes.has(bound.scope) : bound.value !== fn && !contains(fn, bound.value) && holdsState(bound.value);
            }
            if (!holds) {
                ts.forEachChild(at, visit);
            }
        };
        visit(fn);
        return holds;
    });
    const siteAt = (call, region) => {
        const write = writeAt(call, forAwait, fresh, new Set());
        if (write === undefined || !afterAwait(ts, call, regions)) {
            return;
        }
        const outer = outermost(ts, call, region);
        if (write.emit || component || outer === undefined || holdsState(outer)) {
            add(call, `after-await`, write.what);
        }
    };
    for (const region of regions) {
        const visit = (node) => {
            if (skipped(node, region)) {
                return;
            }
            if (ts.isCallExpression(node)) {
                siteAt(node, region);
            }
            ts.forEachChild(node, visit);
        };
        visit(region);
    }
};

// Every site in one block, the hooks' first: a write a watch fires is that, whatever it awaited on the way.
const sitesIn = (ts, block, methods) => {
    const { source, firstLine } = block;
    const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + firstLine;
    const sites = new Map();
    const add = (node, hazard, what, hook) => {
        const key = node.getStart(source);
        if (!sites.has(key)) {
            sites.set(key, { line: lineOf(node), hazard, what, hookLine: hook === undefined ? undefined : lineOf(hook) });
        }
    };
    const reader = readerOf(ts, block, methods);
    hookSites(reader, add);
    awaitSites(reader, add);
    return [...sites.values()];
};
