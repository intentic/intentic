import { callFailure, listedReadOnly } from "./call-failure.js";

// A call that dropped mid-way is said by what it may have done: a command may have run, a read changed nothing. Which
// tools only read is the peer's own word, its tools/list's readOnlyHint, as the hub remembers it per connection.

const LISTED = {
    tools: [
        { name: "screenshot", annotations: { readOnlyHint: true, destructiveHint: false } },
        { name: "run_command", annotations: { readOnlyHint: false, destructiveHint: true } },
        { name: "unannotated" },
        "not a tool",
    ],
};
const hub = { knownTools: (id: string) => (id === "rog" ? LISTED : undefined) };

// What oRPC's link rejects a pending call with when its socket closes.
const dropped = (): Error => Object.assign(new Error("aborted"), { name: "AbortError" });

test("a tool is read-only only where its peer's listing says so", () => {
    expect(listedReadOnly(hub, "rog", "screenshot")).toBe(true);
    expect(listedReadOnly(hub, "rog", "run_command")).toBe(false);
    expect(listedReadOnly(hub, "rog", "unannotated")).toBe(false);
    expect(listedReadOnly(hub, "rog", "missing")).toBe(false);
    expect(listedReadOnly(hub, "rog", undefined)).toBe(false);
    // A peer whose listing the hub never got says nothing.
    expect(listedReadOnly(hub, "omen", "screenshot")).toBe(false);
});

test("a dropped read is said to be safe to call again; a dropped command still says to check first", () => {
    const read = callFailure("device", "rog", "screenshot", dropped(), 60_000, { readOnly: true });
    expect(read).toEqual({
        kind: "dropped",
        text: `"rog" dropped its connection while the screenshot call was running (the device went to sleep, lost its network, or its agent restarted). It only reads, so nothing changed there: it is safe to call again once "rog" is back.`,
    });
    expect(callFailure("device", "rog", "run_command", dropped(), 60_000).text).toContain("It may or may not have finished there: check before running it again.");
    // A deadline is about the device being stuck, not about what the call did: its sentence is the door's either way.
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    expect(callFailure("device", "rog", "screenshot", timeout, 60_000, { readOnly: true, passed: (id) => `${id} passed` }).text).toBe("rog passed");
});
