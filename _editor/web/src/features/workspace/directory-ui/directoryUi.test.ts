import { resolveBridgeCall } from "./directoryUiVerbs";

// The bridge's allowlist IS the security boundary between a folder's own page and the daemon.
it.each([
    [`deleteEverything`],
    // A daemon path or a procedure name smuggled in as a verb is still just an unknown verb.
    [`/workspace/entry`],
    [`workspace.delete`],
    // Every object inherits these; resolving one would hand the frame's own args back as the call to send.
    [`constructor`],
    [`toString`],
    [`__proto__`],
])(`refuses %s, which is not on the allowlist`, (verb) => {
    expect(() => resolveBridgeCall(verb, { path: `/workspace/entry` })).toThrow(/not allowed/);
});

// A crafted id reaches the typed client as an input's value, or encoded in the one raw route; an argument the verb does
// not name is dropped, so the frame cannot widen a call (a limit, another conversation's checkout).
it.each([
    [`listPanels`, {}, { procedure: `panels.list` }],
    [`startPanel`, { repo: `../../etc` }, { procedure: `panels.start`, input: { repo: `../../etc` } }],
    [`stopPanel`, { repo: `app` }, { procedure: `panels.stop`, input: { repo: `app` } }],
    [`readFile`, { path: `a/b c.txt`, agent: `c-1`, limit: 1 }, { procedure: `workspace.file`, input: { path: `a/b c.txt` } }],
    [`panelTerminals`, { repo: `../../etc` }, { path: `/panels/..%2F..%2Fetc/terminals` }],
])(`resolves %s to exactly one call`, (verb, args, call) => {
    expect<unknown>(resolveBridgeCall(verb, args)).toEqual(call);
});

it.each([
    [`startPanel`, {}],
    [`readFile`, { path: `` }],
    [`panelTerminals`, { repo: 7 }],
])(`fails %s loudly on a missing or empty argument`, (verb, args) => {
    expect(() => resolveBridgeCall(verb, args)).toThrow(/non-empty string/);
});
