import { evaluateWhen, isWhenExpression, parseWhen, whenKeys } from "./when.js";

test.each([
    [`chatFocused`, { chatFocused: true }, true],
    [`chatFocused`, { chatFocused: false }, false],
    // An absent key is false, never a throw: an extension may name a key a newer host has not published yet.
    [`neverPublished`, {}, false],
    [`!neverPublished`, {}, true],
    [`tabSurface`, { tabSurface: `` }, false],
    [`selectionSize`, { selectionSize: 0 }, false],
    [`tabSurface == 'chat' && !editableTarget`, { tabSurface: `chat`, editableTarget: false }, true],
    [`tabSurface == 'chat' && !editableTarget`, { tabSurface: `chat`, editableTarget: true }, false],
    [`tabSurface != "chat"`, { tabSurface: `terminal` }, true],
    [`depth >= 2`, { depth: 2 }, true],
    [`depth < 2.5`, { depth: 2 }, true],
    [`enabled == true`, { enabled: true }, true],
    // Across types by string form; ordering holds between numbers alone.
    [`enabled == 'true'`, { enabled: true }, true],
    [`depth > 2`, { depth: `10` }, false],
    [`depth > 2`, {}, false],
    [`outcome in ['failed', 'blocked']`, { outcome: `blocked` }, true],
    [`outcome in ['failed', 'blocked']`, { outcome: `passed` }, false],
    [`outcome not in ['failed', 'blocked']`, { outcome: `passed` }, true],
    [`a || b && c`, { a: true }, true],
    [`(a || b) && c`, { a: true }, false],
    [`!(a && b)`, { a: true }, true],
    // A word that only starts with an operator's is a key.
    [`notify && inbox && chat.tab-active`, { notify: true, inbox: true, "chat.tab-active": true }, true],
])(`%s holds against %j: %p`, (source, context, holds) => {
    expect(evaluateWhen(parseWhen(source), context)).toBe(holds);
});

test.each([`(a && b`, `a &&`, `a == `, `a == 'chat`, `== 'chat'`, `a b`, `a in 'x'`, `a not b`, `a + b`, ``])(`refuses %j`, (source) => {
    expect(isWhenExpression(source)).toBe(false);
});

test("names every key a condition reads, once each", () => {
    expect(whenKeys(parseWhen(`a && (b || !a) && c in ['x']`)).toSorted()).toEqual(["a", "b", "c"]);
});
