import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { stateDocuments } from "../bootstrap/state-registry.js";
import { documentKey } from "./evolution/documents.js";
import { DefaultsSchema, describeUnpinned, unpinnedDefaults } from "./shapes/default-releases.js";

// The shape checks see types, and a changed `.default(…)` keeps the type: every existing file that never wrote the key
// would silently read the new value. So what each document's keys read as is frozen by release beside the shapes
// (generated/state-defaults.json, written by `write-state-shapes.ts --freeze`), and a key whose value moved from its
// newest released one fails here until a `pinDefault` keeps the old value for the files already out there.

const RECORD_FILE = join(packageRoot(import.meta.url), "src", "store", "generated", "state-defaults.json");
// Off the assertion clock; a record that does not read fails the suite here.
const record = DefaultsSchema.parse(JSON.parse(await readFile(RECORD_FILE, "utf8")));

test("no stored document's default moved from its newest released value without a conversion keeping the old one", () => {
    expect(unpinnedDefaults(stateDocuments(), record).map(describeUnpinned)).toEqual([]);
});

test("the record speaks for documents the registry lists", () => {
    const listed = new Set(stateDocuments().map(documentKey));
    // Guards the check above: a record keyed some other way would make it pass on nothing.
    expect(Object.keys(record).filter((key) => listed.has(key)).length).toBeGreaterThan(10);
});
