// Pins what stored-history refuses of a released history: an entry edited, moved or removed, a history dropped from a
// document still defined, and an edit to a conversion kept beside it; and what it leaves alone: an appended entry, a
// reformatted or re-commented one, a retired document, an entry appended to a list a document spreads, and a site that
// says why with allow(stored-history).
import assert from "node:assert/strict";
import { test } from "node:test";
import { historiesOf, shippedChanges, stripped } from "./lib/stored-history.mjs";

const PATH = "_sandbox/sandbox/src/things/things-store.ts";
const document = (history, before = "") =>
    `import { defineDocument } from "../store/evolution/documents.js";\n${before}export const thingsDocument = defineDocument({\n    path: "things.json",\n    schema: ThingSchema,\n    history: ${history},\n});\n`;
const read = (text, more = {}) => historiesOf(new Map([[PATH, text], ...Object.entries(more)]));
const changes = (base, head, more = {}) => {
    const headFiles = { [PATH]: head, ...more };
    return shippedChanges(read(base, more), read(head, more), (path) => (headFiles[path] ?? "").split("\n")).map(
        ({ key, index, gone }) => `${key} ${index + 1} ${gone ? "gone" : "changed"}`,
    );
};

test("a history's entries are read off the source, one per top-level element", () => {
    const { histories, declared } = read(document(`[drop("a"), at("b.*", rename("c", "d")), ...nested("e", [drop("f"), drop("g")])]`));
    assert.deepEqual([...declared], ["thingsDocument"]);
    assert.deepEqual(
        histories.get("thingsDocument").entries.map(({ identity }) => identity),
        [`drop("a")`, `at("b.*",rename("c","d"))`, `...nested("e",[drop("f"),drop("g")])`],
    );
});

test("an edited, reordered or removed shipped entry is a finding", () => {
    const base = document(`[drop("a"), drop("b")]`);
    assert.deepEqual(changes(base, document(`[drop("a"), drop("c")]`)), ["thingsDocument 2 changed"]);
    assert.deepEqual(changes(base, document(`[drop("b"), drop("a")]`)), ["thingsDocument 1 changed"]);
    assert.deepEqual(changes(base, document(`[drop("a")]`)), ["thingsDocument 2 gone"]);
    // Prepended rather than appended: every shipped entry moved.
    assert.deepEqual(changes(base, document(`[drop("z"), drop("a"), drop("b")]`)), ["thingsDocument 1 changed"]);
});

test("a history dropped from a document still defined lost every entry", () => {
    const head = `export const thingsDocument = defineDocument({ path: "things.json", schema: ThingSchema });\n`;
    assert.deepEqual(changes(document(`[drop("a")]`), head), ["thingsDocument 1 gone"]);
});

test("an edit to a conversion defined beside the document is an edit of the entry that names it", () => {
    const ladder = (into) => `const modelLadder = fold("folds model into a ladder", { from: ["model"], into: "${into}" });\n`;
    assert.deepEqual(changes(document(`[modelLadder]`, ladder("models")), document(`[modelLadder]`, ladder("ladder"))), ["thingsDocument 1 changed"]);
    // The same through an import from the one module that exports it.
    const LIB = "_sandbox/sandbox/src/things/conversions.ts";
    const imported = document(`[at("x", keyMoved)]`, `import { keyMoved } from "./conversions.js";\n`);
    assert.deepEqual(
        changes(imported, imported, { [LIB]: `export const keyMoved = transform("moves a key", isOld, (entry) => entry);\n` }).length,
        0,
    );
    const base = read(imported, { [LIB]: `export const keyMoved = transform("moves a key", isOld, (entry) => entry);\n` });
    const head = read(imported, { [LIB]: `export const keyMoved = transform("moves the key", isOld, (entry) => entry);\n` });
    assert.equal(shippedChanges(base, head).length, 1);
});

test("an appended entry, a new comment or another layout is no finding", () => {
    const base = document(`[drop("a"), at("b", rename("c", "d"))]`);
    assert.deepEqual(changes(base, document(`[drop("a"), at("b", rename("c", "d")), drop("e")]`)), []);
    const reflowed = document(
        `[\n        // Retired on 2026-12-01.\n        drop("a"),\n        at(\n            "b",\n            rename("c", "d"),\n        ),\n    ]`,
    );
    assert.deepEqual(changes(base, reflowed), []);
    // Exported and annotated now, the same conversion.
    assert.deepEqual(
        changes(
            document(`[ladder]`, `const ladder = fold("x", { into: "y" });\n`),
            document(`[ladder]`, `export const ladder: Conversion = fold("x", { into: "y" });\n`),
        ),
        [],
    );
});

test("a retired document owes nothing, and a list a document spreads grows at its own end", () => {
    assert.deepEqual(changes(document(`[drop("a")]`), `export const otherDocument = defineDocument({ path: "other.json", schema: S });\n`), []);
    const list = (entries) => `export const SHARED_HISTORY = [${entries}] as const;\n`;
    const LIST = "_shared/contract/src/shared-history.ts";
    const spread = document(`[...SHARED_HISTORY, pinDefault("x", false)]`, `import { SHARED_HISTORY } from "@intentic/contract/shared-history";\n`);
    const base = read(spread, { [LIST]: list(`drop("a")`) });
    assert.deepEqual([...base.histories.keys()], ["thingsDocument", "SHARED_HISTORY"]);
    assert.deepEqual(shippedChanges(base, read(spread, { [LIST]: list(`drop("a"), drop("b")`) })), []);
    assert.deepEqual(
        shippedChanges(base, read(spread, { [LIST]: list(`drop("b")`) })).map(({ key }) => key),
        ["SHARED_HISTORY"],
    );
});

test("allow(stored-history) on the entry, its definition or the history excuses it", () => {
    const base = document(`[drop("a"), ladder]`, `const ladder = fold("x", { into: "y" });\n`);
    const head = (allowEntry, allowDefinition) =>
        document(
            `[\n        drop("a"),\n${allowEntry ? "        // allow(stored-history): the frozen role table keeps what it shipped doing\n" : ""}        ladder,\n    ]`,
            `${allowDefinition ? "// allow(stored-history): reads a frozen table now, converting as it shipped\n" : ""}const ladder = fold("x", { into: "z" });\n`,
        );
    assert.deepEqual(changes(base, head(false, false)), ["thingsDocument 2 changed"]);
    assert.deepEqual(changes(base, head(true, false)), []);
    assert.deepEqual(changes(base, head(false, true)), []);
    const whole = document(`[drop("b")]`).replace("    history:", "    // allow(stored-history): no release ever wrote this file\n    history:");
    assert.deepEqual(changes(document(`[drop("a")]`), whole), []);
});

test("an entry excused with allow(stored-history) excuses itself, not a later edit in the same history", () => {
    const base = document(`[drop("a"), drop("b")]`);
    const head = document(`[\n        // allow(stored-history): no release ever wrote a\n        drop("A"),\n        drop("B"),\n    ]`);
    assert.deepEqual(changes(base, head), ["thingsDocument 2 changed"]);
});

test("a function an entry stands on ends with its body, so an edit to the type declared after it is no finding", () => {
    const helper = (field) => `function isOld(entry: JsonObject): boolean {\n    return entry["v"] === 1;\n}\nexport type Thing = { a: ${field} };\n`;
    const entry = `[transform("x", isOld, (entry) => entry)]`;
    assert.deepEqual(changes(document(entry, helper("string")), document(entry, helper("number"))), []);
    // The function's own body still counts.
    const edited = helper("string").replace(`=== 1`, `=== 2`);
    assert.deepEqual(changes(document(entry, helper("string")), document(entry, edited)), ["thingsDocument 1 changed"]);
});

test("an alias of another history and a type are not read as histories", () => {
    const text = `export const copyDocument = defineDocument({ path: "copy.json", schema: S, history: thingsDocument.history });\ninterface Spec {\n    readonly history: readonly [];\n}\n`;
    assert.deepEqual([...read(text).histories.keys()], []);
});

test("stripping keeps strings whole and drops comments, blanks and trailing commas", () => {
    assert.equal(stripped(`drop( "a b" , // why\n /* note */ ) `), `drop("a b")`);
    assert.equal(stripped("at('x', `y ${z}`,)"), "at('x',`y ${z}`)");
});
