// What costs a claim its hold and what does not. The TypeScript half needs node_modules, which CI's bare checkout of the
// scripts lacks, so it is skipped there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parsers } from "../checks/lib/parsers.mjs";
import { instructionCoverage, speedProof } from "./lib/speed-proof.mjs";
import { criteria, impliedBy, judge, statementFor, statementsOf, subjectOf } from "./lib/statement.mjs";
import { compareOperation, operations, reading } from "../perf/operations.mjs";
import { digestAt, isShipped, packageUnits, unitsOf } from "./lib/units.mjs";

const skip = parsers() === undefined ? "needs node_modules" : false;
const digests = (text, path) => Object.fromEntries(unitsOf(text, path).map(({ name, digest }) => [name, digest]));
const same = (a, b, path) => assert.deepEqual(digests(a, path), digests(b, path));
const differ = (a, b, path) => assert.notDeepEqual(digests(a, path), digests(b, path));

test("TypeScript: comments, layout, quotes and types cost nothing", { skip }, () => {
    same(
        `import { b } from "./b.js";\n/** Adds. */\nexport const add = (x, y) => { return b(x, 'a', y); };`,
        `import type { T } from "./t.js";\nimport { b } from "../lib/b.js";\ninterface Row { a: string }\nexport const add = (\n    x,\n    y,\n) => {\n    // why\n    return b(x, "a", y)\n}`,
        "a.ts",
    );
});

test("TypeScript: what runs differently is different", { skip }, () => {
    differ("const cap = 0.3;", "const cap = 0.35;", "a.ts");
    differ("function f() { return x; }", "function f() { return\nx; }", "a.ts");
    differ("const a = [1, ,];", "const a = [1,];", "a.ts");
    differ("const a = `x  y`;", "const a = `x y`;", "a.ts");
    differ(`import { sign } from "./a.js"; const f = () => sign();`, `import { weak as sign } from "./a.js"; const f = () => sign();`, "a.ts");
    differ(`import { sign } from "ring"; const f = () => sign();`, `import { sign } from "tweetnacl"; const f = () => sign();`, "a.ts");
});

test("Vue: script, template and style are units of their own", { skip }, () => {
    const component = (script, markup) =>
        `<script setup lang="ts">\n${script}\n</script>\n<template>\n${markup}\n</template>\n<style scoped>\np { color: red }\n</style>`;
    const before = digests(component("const n = 1;", "<p>{{ n }}</p>"), "A.vue");
    assert.deepEqual(Object.keys(before), ["n", "template", "style"]);
    const after = digests(component("const n = 1; // one", "<!-- a note -->\n<p>{{ n + 1 }}</p>"), "A.vue");
    assert.deepEqual([after.n === before.n, after.template === before.template, after.style === before.style], [true, false, true]);
});

const BLOOD = `namespace x
/// Doc.
pub const MAX: u64 = 3
@derive(Eq)
pub struct Key {
    pub bytes: [u8; 32]
}
pub fn Key.open(k: Key, text: str) -> str
needs { Native }
{
    let shown = "\${name("}")} \\" // not a comment"
    shown
}
test "nothing" { assert true }
`;

test("Blood: items are found by name, attributes and split signatures with them", () => {
    assert.deepEqual(
        unitsOf(BLOOD, "a.blood").map(({ name }) => name),
        ["MAX", "Key", "Key.open"],
    );
    same(BLOOD, BLOOD.replace("/// Doc.", "// Another.").replace("    shown\n", "      shown // it\n"), "a.blood");
    differ(BLOOD, BLOOD.replace("not a comment", "not  a comment"), "a.blood");
    assert.notEqual(digests(BLOOD, "a.blood").Key, digests(BLOOD.replace("@derive(Eq)\n", ""), "a.blood").Key);
    differ("fn f() {\n    a\n    -b\n}", "fn f() {\n    a - b\n}", "a.blood");
});

const RUST = `use ring::{agreement, rand as random};
const SALT: Label = Label { a: 1 };
#[derive(Debug)]
pub struct Key(u8);
impl Key {
    /// Doc.
    pub fn open<'a>(&'a self) -> char { random::fill(); '}' }
}
impl From<A> for E { fn from(_: A) -> Self { E } }
impl From<B> for E { fn from(_: B) -> Self { E } }
#[cfg(test)]
mod tests { fn helper() {} }
`;

test("Rust: methods are units, imports count where they are used, tests do not", () => {
    assert.deepEqual(
        unitsOf(RUST, "a.rs").map(({ name }) => name),
        ["SALT", "Key", "Key::open", "From<A>for E::from", "From<B>for E::from"],
    );
    same(RUST, RUST.replace("/// Doc.", "/* a /* nested */ note */"), "a.rs");
    const [before, after] = [RUST, RUST.replace("rand as random", "weak as random")].map((text) => digests(text, "a.rs"));
    assert.deepEqual(
        Object.keys(before).filter((name) => before[name] !== after[name]),
        ["Key::open"],
    );
});

test("each criterion says what it asks, and implies only ones that exist", () => {
    for (const [name, { description }] of Object.entries(criteria)) {
        assert.ok(description.length > 0);
        assert.ok(impliedBy(name).every((each) => criteria[each] !== undefined));
    }
    assert.deepEqual(impliedBy("speed/optimal"), ["speed/optimal", "speed/best-known", "speed/within-budget"]);
});

test("a claim holds until its code, what it rests on, a pin or its evidence moves", (t) => {
    const root = mkdtempSync(join(tmpdir(), "attest-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const write = (path, text) => {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    spawnSync("git", ["init", "-q", root]);
    write("lib/under.rs", "pub fn hash() -> u8 { 1 }\npub fn other() -> u8 { 1 }\n");
    write("pkg/a.rs", "pub fn top() -> u8 { mid() }\nfn mid() -> u8 { hash() }\nfn alone() -> u8 { 7 }\n");
    write("pins.env", "LIB_VERSION=1 # why\n");
    write("pkg/attested/report.md", "read\n");
    const statement = statementFor({
        root,
        dir: "pkg",
        criterion: "security/reviewed",
        subject: packageUnits(root, "pkg").map(subjectOf),
        relies: ["lib/under.rs#hash"],
        pins: ["pins.env#LIB_VERSION"],
        evidence: "report.md",
        by: "x",
        at: "2026-01-01",
    });
    write("pkg/attested/security-reviewed.json", JSON.stringify(statement));
    assert.equal(statementsOf(root, "pkg").length, 1);
    const states = () => Object.fromEntries(judge(root, "pkg", statement).units.map(({ name, state }) => [name.split("#")[1], state]));
    const during = (path, text, back, expected) => {
        write(path, text);
        assert.deepEqual(states(), expected);
        write(path, back);
        assert.deepEqual(states(), { top: "holds", mid: "holds", alone: "holds" });
    };
    const A = "pub fn top() -> u8 { mid() }\nfn mid() -> u8 { hash() }\nfn alone() -> u8 { 7 }\n";
    const UNDER = "pub fn hash() -> u8 { 1 }\npub fn other() -> u8 { 1 }\n";
    during("pkg/a.rs", A.replace("{ hash() }", "{ hash() + 1 }"), A, { top: "recheck", mid: "changed", alone: "holds" });
    during("pkg/a.rs", A.replace("fn alone() -> u8 { 7 }\n", ""), A, { top: "holds", mid: "holds", alone: "gone" });
    during("lib/under.rs", UNDER.replace("hash() -> u8 { 1 }", "hash() -> u8 { 2 }"), UNDER, { top: "holds", mid: "recheck", alone: "holds" });
    during("lib/under.rs", UNDER.replace("other() -> u8 { 1 }", "other() -> u8 { 2 }"), UNDER, { top: "holds", mid: "holds", alone: "holds" });
    during("pins.env", "LIB_VERSION=2\n", "LIB_VERSION=1\n", { top: "recheck", mid: "recheck", alone: "recheck" });
    during("pkg/attested/report.md", "read twice\n", "read\n", { top: "recheck", mid: "recheck", alone: "recheck" });
    // A twin in another language shares the name and nothing else.
    write("pkg/twin.blood", "pub fn mid() -> u8 { 1 }\npub fn high() -> u8 { mid() }\n");
    const both = { ...statement, subject: packageUnits(root, "pkg").map(subjectOf) };
    write("pkg/twin.blood", "pub fn mid() -> u8 { 2 }\npub fn high() -> u8 { mid() }\n");
    assert.deepEqual(
        judge(root, "pkg", both).units.map(({ name, state }) => `${name} ${state}`),
        ["a.rs#top holds", "a.rs#mid holds", "a.rs#alone holds", "twin.blood#mid changed", "twin.blood#high recheck"],
    );
    rmSync(join(root, "pkg/twin.blood"));
    // Code that only moved is the same code.
    write("pkg/b.rs", A);
    rmSync(join(root, "pkg/a.rs"));
    assert.deepEqual(states(), { top: "holds", mid: "holds", alone: "holds" });
});

const speedFixture = (t) => {
    const root = mkdtempSync(join(tmpdir(), "attest-speed-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const write = (path, text) => {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    spawnSync("git", ["init", "-q", root]);
    write("pkg/a.rs", "pub fn top() -> u8 { 1 }\npub fn alone() -> u8 { 2 }\n");
    write("_tools/perf/src/instr/scenarios/demo.ts", 'export const scenario = { covers: ["pkg/a.rs#top"], setup: () => () => 1 };\n');
    const baseline = { scenarios: { demo: { instructions: 100 }, other: { instructions: 200 } } };
    write("_tools/perf/baselines/instr.json", JSON.stringify(baseline));
    const report = [
        "# Speed",
        "## What it costs",
        "`demo` took 100 instructions on the largest input.",
        "## What was tried",
        "The alternative was slower.",
        "## Not looked at",
        "Other platforms.",
        "",
    ].join("\n");
    write("pkg/attested/speed.md", report);
    return { root, write, report, baseline };
};

test("speed proof names measured coverage, recorded counts and required report sections", { skip }, (t) => {
    const { root, write, report } = speedFixture(t);
    const proof = speedProof({ root, dir: "pkg", criterion: "speed/within-budget", units: ["a.rs#top"], report });
    assert.deepEqual(proof, {
        relies: ["_tools/perf/src/instr/scenarios/demo.ts"],
        pins: ["_tools/perf/baselines/instr.json#scenarios.demo.instructions"],
    });
    assert.throws(
        () => speedProof({ root, dir: "pkg", criterion: "speed/within-budget", units: ["a.rs#alone"], report }),
        /a\.rs#alone is not exercised/u,
    );
    assert.throws(
        () =>
            speedProof({
                root,
                dir: "pkg",
                criterion: "speed/within-budget",
                units: ["a.rs#top"],
                report: report.replace("## What was tried", "## Attempts"),
            }),
        /## What was tried/u,
    );

    rmSync(join(root, "_tools/perf/baselines/instr.json"));
    write("_tools/perf/src/instr/instr-budgets.ts", 'export const INSTR_BUDGETS = [{ reads: ["demo"] }];\n');
    assert.deepEqual(speedProof({ root, dir: "pkg", criterion: "speed/within-budget", units: ["a.rs#top"], report }), {
        relies: ["_tools/perf/src/instr/instr-budgets.ts", "_tools/perf/src/instr/scenarios/demo.ts"],
        pins: [],
    });
});

test("small fixed work is explicit, and stronger speed claims need their own evidence", { skip }, (t) => {
    const { root, report } = speedFixture(t);
    const fixed = `${report}## Perf proof\n\n\`\`\`json\n{"fixed":{"a.rs#alone":"One bounded lookup."}}\n\`\`\`\n`;
    const claim = (criterion, text = fixed) =>
        speedProof({
            root,
            dir: "pkg",
            criterion,
            units: ["a.rs#alone"],
            available: ["a.rs#top", "a.rs#alone"],
            report: text,
        });
    assert.deepEqual(claim("speed/within-budget"), { relies: [], pins: [] });
    assert.throws(() => claim("speed/best-known"), /## Best known/u);
    assert.throws(() => claim("speed/optimal", `${fixed}## Best known\nThe published runner-up.\n`), /## Optimality proof/u);
    assert.deepEqual(claim("speed/optimal", `${fixed}## Best known\nCompared.\n## Optimality proof\nA lower bound.\n`), {
        relies: [],
        pins: [],
    });
});

test("a speed claim moves only with its own scenario count, not another scenario's", { skip }, (t) => {
    const { root, write, report, baseline } = speedFixture(t);
    const proof = speedProof({ root, dir: "pkg", criterion: "speed/within-budget", units: ["a.rs#top"], report });
    const statement = statementFor({
        root,
        dir: "pkg",
        criterion: "speed/within-budget",
        subject: packageUnits(root, "pkg")
            .filter(({ name }) => name === "a.rs#top")
            .map(subjectOf),
        ...proof,
        evidence: "speed.md",
        by: "test",
        at: "2026-01-01",
    });
    const state = () => judge(root, "pkg", statement).units[0];
    assert.equal(state().state, "holds");
    write("_tools/perf/baselines/instr.json", JSON.stringify({ scenarios: { ...baseline.scenarios, other: { instructions: 201 } } }));
    assert.equal(state().state, "holds");
    write("_tools/perf/baselines/instr.json", JSON.stringify({ scenarios: { ...baseline.scenarios, demo: { instructions: 101 } } }));
    assert.equal(state().state, "recheck");
    assert.match(state().why.join("\n"), /scenarios\.demo\.instructions/u);
});

test("the repository's own scenarios and budgets resolve as speed proof", { skip }, () => {
    const root = join(import.meta.dirname, "../..");
    const proof = speedProof({
        root,
        dir: "_tools/code-read",
        criterion: "speed/within-budget",
        units: ["src/stat.ts#codeLineStat"],
        report: readFileSync(join(root, "_tools/code-read/attested/speed.md"), "utf8"),
    });
    assert.deepEqual(proof.pins, [
        "_tools/perf/baselines/instr.json#scenarios.code-lines-appended.instructions",
        "_tools/perf/baselines/instr.json#scenarios.code-lines.instructions",
    ]);
    assert.ok(proof.relies.includes("_tools/perf/src/instr/fixtures.ts"));
    for (const [scenario, units] of instructionCoverage(root)) {
        for (const unit of units) {
            assert.ok(digestAt(root, unit) !== undefined, `${scenario} names a live production unit: ${unit}`);
        }
    }
});

test("Kotlin methods keep locals inside the method, distinguish overloads and reopen on any change to their file", () => {
    const source = `package demo
import demo.Dependency
/* object False { fun pretend() {} } */
object Tree {
    fun list(root: Node): Int {
        fun count(n: Node) = 1
        val s = """{ fun other() {} }"""
        return count(root)
    }
    fun list() { println("}") }
}
fun top() {}
`;
    assert.deepEqual(Object.keys(digests(source, "Tree.kt")), ["Tree.list", "Tree.list~2", "top", "declarations"]);
    assert.notEqual(digests(source, "Tree.kt")["Tree.list"], digests(source.replace("Dependency", "Other"), "Tree.kt")["Tree.list"]);
    assert.equal(isShipped("control/src/main/kotlin/Tree.kt"), true);
    for (const set of ["test", "androidTest", "sharedTest", "testDirectDebug"]) {
        assert.equal(isShipped(`control/src/${set}/kotlin/Tree.kt`), false);
    }
    assert.equal(isShipped("src/background/scripts/runtime.ts"), true);
    assert.equal(isShipped("scripts/package.mjs"), false);
});

test("operation proof requires a named test, exact unit, valid limit and successful replay, and tracks its inputs", { skip }, (t) => {
    const { root, write, report } = speedFixture(t);
    const path = "_tools/perf/operations/files.json";
    const dir = "_devices/demo";
    const unit = "src/read.ts#read";
    const spec = `${dir}/src/read.test.ts`;
    const fixture = `${dir}/src/fixtures/case.ts`;
    const operation = { what: "read a file twice", metric: "opens", max: 1, covers: [`${dir}/${unit}`], test: spec, fixtures: [fixture] };
    const source = report.replace("demo", "files");
    const prove = (verify, text = source) => speedProof({ root, dir, criterion: "speed/within-budget", units: [unit], report: text, verify });
    write(`${dir}/src/read.ts`, "export const read = () => 1;");
    write(`${dir}/attested/speed.md`, source);
    write("_tools/perf/operations.mjs", "runner");
    write(path, JSON.stringify(operation));
    assert.throws(() => prove(), /missing.*read.test/u);
    write(spec, "test");
    write(fixture, "fixture");
    assert.throws(() => prove(undefined, report), /must name its files/u);
    for (const max of [-1, null, 0.1, "1"]) {
        write(path, JSON.stringify({ ...operation, max }));
        assert.throws(() => prove(), /budget/u);
    }
    write(path, JSON.stringify({ ...operation, covers: [`${dir}/src/read.ts#another`] }));
    assert.throws(() => prove(), /not exercised/u);
    write(path, JSON.stringify(operation));
    assert.throws(
        () =>
            prove(() => {
                throw new Error("over budget");
            }),
        /over budget/u,
    );
    const verified = [];
    const proof = prove((op) => verified.push(op.name));
    assert.deepEqual(verified, ["files"]);
    const statement = statementFor({
        root,
        dir,
        criterion: "speed/within-budget",
        subject: packageUnits(root, dir).map(subjectOf),
        ...proof,
        evidence: "speed.md",
        by: "test",
        at: "2027-01-02",
    });
    const state = () => judge(root, dir, statement).units[0].state;
    assert.equal(state(), "holds");
    for (const input of [path, spec, fixture, "_tools/perf/operations.mjs"]) {
        const original = readFileSync(join(root, input), "utf8");
        write(input, `${original}\n`);
        assert.equal(state(), "recheck");
        write(input, original);
        assert.equal(state(), "holds");
    }
});

test("operation results fail closed on missing, duplicate or invalid counts, and all registered units exist", { skip }, () => {
    assert.deepEqual(reading("open", "  PERF open 0 checked result\n"), { count: 0, result: "checked result" });
    for (const output of ["", "PERF open 1", "PERF open -1 ok", "PERF open 1 ok\nPERF open 2 ok", "PERF open 9007199254740992 ok"]) {
        assert.throws(() => reading("open", output), /expected one/u);
    }
    const root = join(import.meta.dirname, "../..");
    for (const op of operations(root)) {
        const names = new Set(packageUnits(root, op.pkg).map((unit) => `${op.pkg}/${unit.name}`));
        for (const unit of op.covers) {
            assert.ok(names.has(unit), unit);
        }
    }
});

test("an operation budget allows a slower base but never an unequal result or a slow current revision", () => {
    const op = { name: "test", max: 0, metric: "file opens" };
    const good = { result: "same", count: 0 };
    const slow = { ...good, count: 1 };
    assert.match(compareOperation(op, good, slow), /1 -> 0/u);
    assert.throws(() => compareOperation(op, slow), /over budget/u);
    assert.throws(() => compareOperation(op, good, { ...slow, result: "other" }), /results differ/u);
});
