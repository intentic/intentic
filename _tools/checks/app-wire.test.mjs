// What the check reads of the phone's two languages, and what it calls a gap: a schema's word, kind or field no type has.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gapsOf, unanswered } from "./app-wire.mjs";
import { bloodTypes, rustTypes } from "./lib/wire-types.mjs";

const RUST = `
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    /// Its state, as { the daemon } says it.
    pub status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<Millis>,
    pub jobs: Vec<Job>,
    #[serde(rename = "type")]
    pub sort: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Job { pub id: String }
open_enum! {
    pub enum Status {
        Idle = "idle",
        InProgress = "in_progress",
    }
}
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Fact {
    #[serde(rename_all = "camelCase")]
    TurnDone { ended_at: Millis },
    Job(Box<Job>),
    #[serde(other)]
    Other,
}
`;
const BLOOD = `
@derive(jsonx.Json, Eq)
@jsonx.Json(rename_all: "camelCase")
pub struct Summary {
    /// Its state.
    pub status: Status
    @jsonx.Json(omit: true) pub started_at: Option<Millis> = .None
    pub jobs: Vec<Job>
    @jsonx.Json(rename: "type") pub sort: Option<str> = .None
}
@derive(jsonx.Json)
pub struct Job { pub id: str }
@jsonx.Json(rename_all: "snake_case")
pub enum Status {
    Idle
    InProgress
    @jsonx.Json(untagged: true) Other(str)
}
@jsonx.Json(tag: "kind", rename_all: "camelCase")
pub enum Fact {
    @jsonx.Json(rename_all: "camelCase") TurnDone { ended_at: Millis }
    Job(Box<Job>)
    @jsonx.Json(untagged: true) Other(std.json.Value)
}
`;
const text = { type: "string" };
const object = (properties) => ({ type: "object", properties });
const SCHEMAS = {
    AgentSummarySchema: object({
        status: { enum: ["idle", "in_progress", "paused"] },
        startedAt: { type: "number" },
        type: text,
        sealed: { type: "boolean" },
        jobs: { type: "array", items: object({ id: text, ports: { type: "array", items: { type: "number" } } }) },
    }),
    FactSchema: {
        anyOf: [
            object({ kind: { const: "turnDone" }, endedAt: { type: "number" }, cost: { type: "number" } }),
            object({ kind: { const: "job" }, id: text }),
            object({ kind: { const: "note" }, text }),
        ],
    },
};
const roots = [
    ["Summary", "AgentSummarySchema"],
    ["Fact", "FactSchema"],
];

test("a word, a kind and a drawn field the contract has and the type lacks are gaps, alike in both languages", () => {
    const wanted = [`Status: "paused"`, "Summary.sealed", "Job.ports", `Fact: kind "note"`];
    for (const types of [rustTypes(RUST), bloodTypes(BLOOD)]) {
        assert.deepEqual([...gapsOf(types, roots, (key) => SCHEMAS[key])].toSorted(), wanted.toSorted());
    }
});

test("a type written into another's fields is read with them: a struct's fields are its own, a union says its kinds", () => {
    const rust = `
#[serde(rename_all = "camelCase")]
pub struct Row { pub owed: bool, #[serde(flatten)] pub what: What, #[serde(flatten)] pub words: Words }
pub struct Words { pub text: String }
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum What { Disk { free: u32 }, #[serde(other)] Other }`;
    const blood = `
@jsonx.Json(rename_all: "camelCase")
pub struct Row {
    pub owed: bool
    @jsonx.Json(flatten: true) pub what: What
    @jsonx.Json(flatten: true, default: true) pub words: Words = Words {}
}
pub struct Words { pub text: str }
@jsonx.Json(tag: "kind", rename_all: "camelCase")
pub enum What {
    Disk { free: u32 }
    @jsonx.Json(other: true) Other
}`;
    const kinds = { anyOf: [object({ kind: { const: "disk" }, owed: { type: "boolean" }, free: { type: "number" }, text }), object({ kind: { const: "backup" }, owed: { type: "boolean" }, text })] };
    // One written in alone has no word of its own for what neither holds.
    const alone = object({ owed: { type: "boolean" }, text, at: { type: "number" } });
    for (const types of [rustTypes(rust), bloodTypes(blood)]) {
        assert.ok(gapsOf(types, [["Row", "RowSchema"]], () => kinds).has('What: kind "backup"'));
        const without = new Map([...types].map(([name, found]) => [name, name === "Row" ? [{ ...found[0], flattened: ["Words"] }] : found]));
        assert.deepEqual([...gapsOf(without, [["Row", "AgentSummarySchema"]], () => alone)], ["Row.at"]);
    }
});

test("of two types of one name the one the schema is about is read", () => {
    const types = rustTypes(`${RUST}\n#[serde(rename_all = "camelCase")]\npub struct Status { pub label: String }`);
    assert.ok(gapsOf(types, roots, (key) => SCHEMAS[key]).has(`Status: "paused"`));
});

test("a call into the page that the page does not declare is said", () => {
    const handoff = "export interface IntenticEmbed {\n    /** Back. */\n    back(): boolean;\n    menu(agent: string): readonly Row[];\n}\n";
    assert.deepEqual(unanswered([`run("window.intenticEmbed && window.intenticEmbed.back()")`, `intenticEmbed.search("x")`], handoff), ["search"]);
});
