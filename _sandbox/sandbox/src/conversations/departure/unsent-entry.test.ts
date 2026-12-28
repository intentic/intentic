import { conversationEntry } from "../registry/agents-store.testing.js";
import { unsentEntry } from "./unsent-entry.js";

test("a message called back unsent leaves nobody waiting for its ending, unless somebody already was", () => {
    const sent = { ...conversationEntry({ id: "c1" }), awaited: true };
    expect(unsentEntry(sent, undefined, 5)).not.toHaveProperty("awaited");
    const { ending, profile } = sent;
    expect(unsentEntry(sent, { ending, profile, sessionId: undefined, pick: undefined, typed: undefined, awaited: true }, 5)).toMatchObject({ awaited: true });
});
