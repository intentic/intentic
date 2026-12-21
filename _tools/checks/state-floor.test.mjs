import assert from "node:assert/strict";
import { test } from "node:test";
import { describeRetiredForm, frozenFormsBelowStateFloor } from "./lib/state-floor.mjs";

const records = {
    "workspace:settings.json": [
        { type: "{ old: string }", since: "v1.188.0" },
        { type: "{ current: string }", since: "v1.250.0" },
        { type: "{ newest: string }", since: "unreleased" },
    ],
    "workspace:still-current.json": [{ type: "{ old: string }", since: "v1.188.0" }],
};

test("a shape is below the floor only once its successor had shipped by it", () => {
    assert.deepEqual(frozenFormsBelowStateFloor(records, "1.249.0"), []);
    assert.deepEqual(frozenFormsBelowStateFloor(records, "1.250.0"), [
        { document: "workspace:settings.json", since: "v1.188.0", through: "v1.250.0" },
    ]);
});

test("the removal plan names the frozen shape and its conversion history", () => {
    assert.equal(
        describeRetiredForm({ document: "workspace:settings.json", since: "v1.188.0", through: "v1.250.0" }),
        "workspace:settings.json: frozen shape v1.188.0 ended at v1.250.0; remove this shape and the conversion history that only reads it",
    );
});
