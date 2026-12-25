import { lockShrinkage, shrunkSurfaces } from "@intentic/constants/contract-shrink";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { claimedContractShrink, contractShrinkBetween } from "./contract-shrink.js";

// The gate's own judgments (_tools/checks/contract-shrink.mjs reads the same module): the drafter and the gate must call
// the same shapes shrunk.

const text = { type: "string" };

test.each<[string, Record<string, unknown>, Record<string, unknown>, string[]]>([
    ["a property removed", { A: { properties: { body: text, id: text } } }, { A: { properties: { id: text } } }, ["A.properties.body"]],
    ["growth", { A: { enum: ["one"], oneOf: [{ kind: "x" }] } }, { A: { enum: ["one", "two"], oneOf: [{ kind: "x" }, { kind: "y" }], added: true } }, []],
    // Arrays keep declaration order, so position means nothing: the variant must be offered somewhere in head.
    ["a reordered variant that lost a field", { A: { oneOf: [{ kind: "a" }, { kind: "b", extra: text }] } }, { A: { oneOf: [{ kind: "b" }, { kind: "a" }] } }, ["A.oneOf[1]"]],
    ["a type that changed", { A: text }, { A: { type: "number" } }, ["A.type"]],
    ["a whole schema gone, once", { A: text, description: text }, { A: text }, ["description"]],
    ["prose re-worded or dropped", { A: { description: "old", ...text }, B: { description: "gone", ...text } }, { A: { description: "new", ...text }, B: text }, []],
    // Prose is skipped only where the key is a keyword, never where it names a field.
    ["a field named description", { A: { properties: { description: text } } }, { A: { properties: {} } }, ["A.properties.description"]],
])("%s", (_what, base, head, removed) => {
    expect(shrunkSurfaces(base, head)).toEqual(removed);
});

test("a lock that is not JSON shrinks nothing", () => {
    expect(lockShrinkage(`{"A":{"enum":["x","y"]}}`, `{"A":{"enum":["x"]}}`)).toEqual([`A.enum "y"`]);
    expect([lockShrinkage("not json", "{}"), lockShrinkage("{}", "not json")]).toEqual([[], []]);
});

test("a shrink is read off the lock files alone, between the tree and HEAD or two commits, and one a side lacks is none", async () => {
    const lock = (properties: Record<string, unknown>): string => JSON.stringify({ A: { properties } });
    const dir = await newRepo(await tempDir(), { "contract.lock.json": lock({ id: text, body: text }), "gone/contract.lock.json": lock({ id: text }), "other.json": lock({ id: text }) });
    const base = await sh(dir, "rev-parse", "HEAD");
    const files = { "contract.lock.json": lock({ id: text }), "gone/contract.lock.json": undefined, "new/contract.lock.json": lock({ id: text }), "other.json": lock({}) };
    await write(dir, files);
    expect(await claimedContractShrink(dir, Object.keys(files))).toEqual(["A.properties.body"]);
    const tip = await commit(dir);
    expect(await contractShrinkBetween(dir, base, tip)).toEqual(["A.properties.body"]);
    expect(await contractShrinkBetween(dir, base, "0".repeat(40))).toEqual([]);
});
