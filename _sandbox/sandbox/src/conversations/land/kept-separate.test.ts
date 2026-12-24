import { conversationEntry } from "../registry/agents-store.testing.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { keptSeparate, openingPostures } from "./kept-separate.js";

// A chat told to keep its work, one told to land it, one that never said, and what each started.
const record = (id: string, postures: PersistedAgent["postures"], identity: PersistedAgent["identity"] = {}): PersistedAgent =>
    conversationEntry({ id, postures, identity });
const HELD = record("held", { autoLand: false });
const records = [
    HELD,
    record("landing", { autoLand: true }),
    record("silent", {}),
    record("child", {}, { startedBy: "agent:held" }),
    record("grandchild", {}, { startedBy: "agent:child" }),
    record("released", { autoLand: true }, { startedBy: "agent:held" }),
    record("silent-child", {}, { startedBy: "agent:silent" }),
    record("home", { autoLand: false }, { home: true }),
    record("home-child", {}, { startedBy: "agent:home" }),
    record("orphan", {}, { startedBy: "agent:gone" }),
    record("persons", {}, { startedBy: "ada@example.com" }),
    record("loop", {}, { startedBy: "agent:loop" }),
];
const entryOf = (id: string): PersistedAgent | undefined => records.find((entry) => entry.id === id);

test("a conversation's work is held by its own answer, else by the nearest one above it, and never by a home's", () => {
    const held = records.filter((entry) => keptSeparate(entry, entryOf)).map((entry) => entry.id);
    expect(held).toEqual(["held", "child", "grandchild"]);
    expect(keptSeparate(undefined, entryOf)).toBe(false);
});

test("a hold lifted on a parent reaches the subagents it already has", () => {
    const lifted = (id: string) => (id === "held" ? { ...HELD, postures: {} } : entryOf(id));
    expect(keptSeparate(entryOf("grandchild"), lifted)).toBe(false);
});

// A fork carries its source's unlanded files, so it opens held where the source is, unless its opening says otherwise.
test.each([
    ["a fork of a held chat", { forkedFrom: { conversationId: "held" } }, { autoLand: false }],
    ["a fork of a held chat's subagent", { forkedFrom: { conversationId: "child" } }, { autoLand: false }],
    ["a fork of a held chat told to land", { forkedFrom: { conversationId: "held" }, postures: { autoLand: true } }, { autoLand: true }],
    ["a fork of a held chat with other answers", { forkedFrom: { conversationId: "held" }, postures: { limit: "resend" } }, { autoLand: false, limit: "resend" }],
    ["a fork of a chat that lands", { forkedFrom: { conversationId: "landing" } }, {}],
    ["a fork of a chat no longer held here", { forkedFrom: { conversationId: "gone" } }, {}],
    ["a chat cut from nothing", { postures: { limit: "resend" } }, { limit: "resend" }],
] as const)("%s opens with %j as %j", (_case, turn, postures) => {
    expect(openingPostures(turn, entryOf)).toEqual(postures);
});
